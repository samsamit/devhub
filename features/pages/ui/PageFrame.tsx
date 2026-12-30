// A page in its sandboxed frame (ADR 0003): an opaque origin (`allow-scripts`
// only, never `allow-same-origin`), the CSP and dev-hub's nonced script from
// template.ts, fresh randoms per render, messages heard only from this
// render's frame, and a guard that puts the page back when it navigates away:
// at once when the page says it is being left, and on any load dev-hub didn't
// start.

import { appearanceVersion } from "@dev-hub/core/client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { stampSections } from "../sections.ts";
import {
  PAGE_FONTS,
  PAGE_TOKENS,
  pageDocument,
  type PageFont,
  type SectionBox,
} from "../template.ts";
import { namesBundled, pageFonts } from "./fonts.ts";
import { acceptMessage, filesBase, randomHex, safeLinkUrl, withoutNavigation } from "./frame.ts";

/** Whether the app shows dark: the `dark` class on <html> (web/src/main.tsx). */
function subscribeTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}
const isDark = () => document.documentElement.classList.contains("dark");

/**
 * dev-hub's resolved token values, as the page's base takes them: the
 * colours, radius and heading weight, the font stacks and the root text size
 * (docs/specs/appearance.md 6). template.ts checks each before it is written.
 */
function readTokens(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  return {
    ...Object.fromEntries(
      [...PAGE_TOKENS, ...PAGE_FONTS].map((name) => [name, style.getPropertyValue(`--${name}`)]),
    ),
    "root-size": style.fontSize,
  };
}

/** The app's font stacks, as the page takes them. */
const readStacks = () => {
  const style = getComputedStyle(document.documentElement);
  return PAGE_FONTS.map((name) => style.getPropertyValue(`--${name}`));
};

/** How often a page may navigate away before dev-hub stops drawing it. */
const MAX_ESCAPES = 3;

/** One empty list, so a page without files keeps its memo. */
const NO_FILES: readonly { name: string; url: string }[] = [];

export function PageFrame({
  html,
  title,
  files = NO_FILES,
  onAnchor,
  onEscape,
  onSections,
}: {
  html: string;
  title: string;
  /** The page's stored files (T-98): `files/<name>` in the HTML loads them from dev-hub. */
  files?: readonly { name: string; url: string }[];
  /** An in-page link was followed: scroll the pane to this offset in the page. */
  onAnchor: (top: number) => void;
  /**
   * The page tried to move its frame to another document: it has been put
   * back, or after `MAX_ESCAPES` tries no longer shown (`stopped`).
   */
  onEscape: (stopped: boolean) => void;
  /** Where each section is drawn, as dev-hub's script in the frame measured it (ADR 0008). */
  onSections?: (boxes: readonly SectionBox[]) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const dark = useSyncExternalStore(subscribeTheme, isDark);
  // Each appearance this window applies (hub.appearance) draws the page again in it.
  const appearance = useSyncExternalStore(appearanceVersion.subscribe, appearanceVersion.get);
  const [height, setHeight] = useState(160);
  // Sections are stamped under an attribute named afresh for this view, so the
  // page's own markup can't pass a lookalike to dev-hub's measuring.
  const [sectionAttr] = useState(() => `data-dh-section-${randomHex(8)}`);
  // Files load from dev-hub's own localhost address, and the CSP admits that route alone.
  // References resolve (or say they're missing) on any page; the CSP opens only with files.
  const base = filesBase(window.location);
  const body = useMemo(
    () => withoutNavigation(stampSections(html, sectionAttr), { files, filesBase: base }),
    [html, sectionAttr, files, base],
  );
  const cspBase = files.length > 0 ? base : undefined;
  // Counted per version of the page: each escape draws it again with new
  // randoms, and a new version (the agent's fix) starts from none.
  const [escapes, setEscapes] = useState({ body, count: 0 });
  const generation = escapes.body === body ? escapes.count : 0;
  // The bundled fonts the app uses, embedded once they are fetched (the frame loads nothing).
  // null until known: a page opens once, in its fonts, rather than drawing twice.
  const [fonts, setFonts] = useState<readonly PageFont[] | null>(() =>
    namesBundled(readStacks()) ? null : [],
  );
  useEffect(() => {
    let live = true;
    const stacks = readStacks();
    void pageFonts(stacks).then((found) => {
      const key = (list: readonly PageFont[]) => list.map((f) => `${f.family}/${f.weight}`).join();
      if (live) setFonts((now) => (now && key(now) === key(found) ? now : found));
    });
    return () => {
      live = false;
    };
  }, [appearance]);
  const render = useMemo(() => {
    const nonce = randomHex();
    const token = randomHex();
    return {
      token,
      doc: pageDocument({
        html: body,
        tokens: readTokens(),
        dark,
        nonce,
        token,
        sectionAttr,
        fonts: fonts ?? [],
        filesBase: cspBase,
      }),
    };
    // `generation` asks for a fresh render of the same page; `appearance`, one in new tokens.
  }, [body, dark, generation, sectionAttr, appearance, fonts, cspBase]);
  // A load that dev-hub didn't start (a new srcdoc) is the page navigating.
  const expecting = useRef(false);
  useLayoutEffect(() => {
    expecting.current = true;
  }, [render]);

  const escaped = () => {
    const count = generation + 1;
    onEscape(count >= MAX_ESCAPES);
    setEscapes({ body, count });
  };
  const latest = useRef({ token: render.token, onAnchor, escaped, onSections });
  latest.current = { token: render.token, onAnchor, escaped, onSections };
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const message = acceptMessage(event, frame.current?.contentWindow, latest.current.token);
      if (!message) return;
      if (message.type === "height") setHeight(message.height);
      else if (message.type === "anchor") latest.current.onAnchor(message.top);
      // This render's page is being left, and dev-hub didn't redraw it (a
      // redraw changes the token first): a navigation. Draw it back now.
      else if (message.type === "leaving") latest.current.escaped();
      else if (message.type === "sections") latest.current.onSections?.(message.boxes);
      else {
        const url = safeLinkUrl(message.url, window.location.origin);
        if (url) window.open(url, "_blank", "noopener,noreferrer");
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  if (generation >= MAX_ESCAPES || fonts === null) return null;
  return (
    // A frame of its own per render: a new srcDoc in a loaded one adds an entry to the tab's
    // history, and the browser's Back would step the page instead of the pane (T-76).
    <iframe
      key={render.token}
      ref={frame}
      title={title}
      srcDoc={render.doc}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      allow=""
      className="block w-full border-0"
      style={{ height }}
      onLoad={() => {
        if (expecting.current) {
          expecting.current = false;
          return;
        }
        escaped();
      }}
    />
  );
}
