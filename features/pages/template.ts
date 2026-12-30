// The document a page is shown as (ADR 0003, docs/specs/pages.md 5): the CSP
// first, then dev-hub's one script (with the render's nonce), then the base
// stylesheet on dev-hub's own tokens, then the agent's HTML. Pure: the
// browser's frame (ui/PageFrame.tsx) supplies the tokens, nonce and token.

/** dev-hub's tokens a page gets, read from the app's resolved CSS variables. */
export const PAGE_TOKENS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "muted",
  "muted-foreground",
  "border",
  "primary",
  "primary-foreground",
  "accent",
  ...["success", "warning", "danger", "info", "waiting", "neutral"].flatMap((t) => [
    `status-${t}`,
    `status-${t}-soft`,
  ]),
  // The appearance's charts, diffs, radius and heading weight (docs/specs/appearance.md 6).
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "diff-added",
  "diff-added-foreground",
  "diff-removed",
  "diff-removed-foreground",
  "radius",
  "font-weight-semibold",
] as const;

/** The font stacks a page gets, checked by `safeFontStack` rather than `safeValue`. */
export const PAGE_FONTS = ["font-sans", "font-mono", "font-heading"] as const;

/**
 * The policy every page runs under; `nonce` admits dev-hub's own script alone.
 * `filesBase` (dev-hub's `http://localhost:<port>`) admits images and media
 * from its files route alone (ADR 0003, decision 7).
 */
export function pageCsp(nonce: string, filesBase?: string): string {
  if (filesBase !== undefined && !/^http:\/\/localhost:\d{1,5}$/.test(filesBase)) {
    throw new Error("a page loads files only from dev-hub's own http://localhost:<port>");
  }
  const files = filesBase ? ` ${filesBase}/api/files/` : "";
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    `img-src data:${files}`,
    "font-src data:",
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    files ? `media-src${files}` : "media-src 'none'",
    "manifest-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** Where a section is drawn in the page: its anchor, and its box from the page's top left. */
export type SectionBox = {
  anchor: string;
  top: number;
  left: number;
  width: number;
  height: number;
};

/** What dev-hub's script in a page may tell the view. */
export type FrameMessage =
  | { type: "height"; height: number }
  /** Each stamped section's box in the page, in CSS pixels (page-context.md 4). */
  | { type: "sections"; boxes: SectionBox[] }
  | { type: "anchor"; top: number }
  | { type: "link"; url: string }
  | { type: "leaving" };

/**
 * dev-hub's script in the page: reports the content's height, turns every
 * link click into a message (the view opens or scrolls; the frame never
 * navigates), and says when the page is being left, which only a navigation
 * dev-hub didn't start can cause (the view then draws the page again at once,
 * without waiting for the other document's load, which it controls).
 */
function frameScript(token: string, sectionAttr: string | null): string {
  // Each stamped section's box, sent when it changes (ADR 0008). An h2's box
  // runs to the next h1 or h2. Only the elements dev-hub stamped, under an
  // attribute named afresh per page, so the page's markup can't add one.
  const sections = sectionAttr
    ? `
  // Taken from the prototypes before the page's markup is parsed: a named
  // element (<img name="querySelectorAll">) can shadow them on document or a form.
  const D = Document.prototype, E = Element.prototype;
  const qsa = D.querySelectorAll, range = D.createRange, attr = E.getAttribute, rect = E.getBoundingClientRect;
  const tag = Object.getOwnPropertyDescriptor(E, "tagName").get;
  const bodyOf = Object.getOwnPropertyDescriptor(D, "body").get;
  const last = Object.getOwnPropertyDescriptor(Node.prototype, "lastChild").get;
  let lastBoxes = "";
  const sections = () => { try {
    const heads = [...qsa.call(document, "h1, h2")];
    const boxes = [];
    for (const el of qsa.call(document, "[${sectionAttr}]")) {
      let r = rect.call(el);
      if (tag.call(el) === "H2") {
        const rg = range.call(document);
        rg.setStartBefore(el);
        const next = heads[heads.indexOf(el) + 1];
        if (next) rg.setEndBefore(next); else rg.setEndAfter(last.call(bodyOf.call(document)) || el);
        r = rg.getBoundingClientRect();
      }
      boxes.push({ anchor: attr.call(el, "${sectionAttr}"), top: r.top + scrollY, left: r.left + scrollX, width: r.width, height: r.height });
      if (boxes.length >= 500) break;
    }
    const json = JSON.stringify(boxes);
    if (json !== lastBoxes) { lastBoxes = json; post({ type: "sections", boxes }); }
  } catch {} };`
    : `
  const sections = () => {};`;
  return `(() => {
  const post = (m) => parent.postMessage(Object.assign({ dh: "${token}" }, m), "*");
  const root = document.documentElement;${sections}
  const report = () => { post({ type: "height", height: Math.ceil(root.getBoundingClientRect().height) }); sections(); };
  // The root too: a page that centres its own body moves it on a resize without resizing it.
  addEventListener("DOMContentLoaded", () => { const o = new ResizeObserver(report); o.observe(document.body); o.observe(root); report(); });
  addEventListener("load", report);
  addEventListener("pagehide", () => post({ type: "leaving" }));
  const XLINK = "http://www.w3.org/1999/xlink";
  const follow = (e) => {
    const a = e.target instanceof Element ? e.target.closest("a, area") : null;
    if (!a) return;
    e.preventDefault();
    const href = (a.getAttribute("href") ?? a.getAttributeNS(XLINK, "href") ?? "").trim();
    if (e.type !== "click" || href === "") return;
    if (href.startsWith("#")) {
      let el = null;
      try { el = document.getElementById(decodeURIComponent(href.slice(1))); } catch {}
      post({ type: "anchor", top: el ? Math.round(el.getBoundingClientRect().top + scrollY) : 0 });
      return;
    }
    // Absolute links only: a relative one would resolve against dev-hub's own address.
    try { post({ type: "link", url: new URL(href).href }); } catch {}
  };
  document.addEventListener("click", follow, true);
  document.addEventListener("auxclick", follow, true);
})();`;
}

/** A token's value as CSS takes it; anything else is dropped. */
const safeValue = (v: string) => (/^[\w\s().,%/#+-]*$/.test(v) ? v.trim() : "");

/**
 * A font stack as CSS takes it: names in double quotes (letters, digits,
 * spaces, `.`, `_`, `-`) or bare keywords, comma-separated; anything else is
 * dropped whole.
 */
export function safeFontStack(v: string): string {
  const parts = v.split(",").map((p) => p.trim());
  const ok = parts.every(
    (p) => /^"[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}"$/.test(p) || /^-?[A-Za-z][\w-]{0,40}$/.test(p),
  );
  return ok && parts.length <= 12 ? parts.join(", ") : "";
}

/** A bundled font as the page embeds it (docs/specs/appearance.md 4). */
export type PageFont = { family: string; weight: string; data: string };

/** Only dev-hub's own families, a weight or range, and base64 woff2 data. */
const safeFont = (f: PageFont) =>
  /^dev-hub [A-Za-z0-9 ]{1,40}$/.test(f.family) &&
  /^\d{3}( \d{3})?$/.test(f.weight) &&
  /^data:font\/woff2;base64,[A-Za-z0-9+/]+={0,2}$/.test(f.data);

/** The app's root text size, e.g. `16px`, which rem sizes in the page follow. */
const safeRootSize = (v: string) => (/^\d{1,2}(\.\d{1,3})?px$/.test(v.trim()) ? v.trim() : "");

/**
 * The page's whole document. `tokens` are dev-hub's values by name (without
 * `--`); `nonce` and `token` are fresh random strings for this render.
 */
export function pageDocument(input: {
  html: string;
  tokens: Readonly<Record<string, string>>;
  dark: boolean;
  nonce: string;
  token: string;
  /** The attribute the view stamped sections with (`stampSections`), to measure them. */
  sectionAttr?: string;
  /** dev-hub's bundled fonts the app uses, as `data:` woff2 (the frame loads nothing). */
  fonts?: readonly PageFont[];
  /** dev-hub's address the page's stored files load from (`pageCsp`), when it has any. */
  filesBase?: string;
}): string {
  const { html, tokens, dark, nonce, token, sectionAttr = null, fonts = [], filesBase } = input;
  if (!/^[0-9a-f]{16,}$/.test(nonce) || !/^[0-9a-f]{16,}$/.test(token)) {
    throw new Error("a page's nonce and token are random hex");
  }
  if (sectionAttr !== null && !/^data-dh-section-[0-9a-f]{8,64}$/.test(sectionAttr)) {
    throw new Error("a page's section attribute is dev-hub's, with random hex");
  }
  const vars = [
    ...PAGE_TOKENS.map((name) => {
      const value = safeValue(tokens[name] ?? "");
      return value ? `--${name}: ${value};` : "";
    }),
    ...PAGE_FONTS.map((name) => {
      const value = safeFontStack(tokens[name] ?? "");
      return value ? `--${name}: ${value};` : "";
    }),
  ].join(" ");
  const rootSize = safeRootSize(tokens["root-size"] ?? "");
  const faces = fonts
    .filter(safeFont)
    .map(
      (f) =>
        `@font-face { font-family: "${f.family}"; src: url(${f.data}) format("woff2"); ` +
        `font-weight: ${f.weight}; font-display: swap; }`,
    );
  return (
    `<!doctype html><html><head>` +
    `<meta http-equiv="Content-Security-Policy" content="${pageCsp(nonce, filesBase)}">` +
    `<script nonce="${nonce}">${frameScript(token, sectionAttr)}</script>` +
    `<style>${faces.length ? `${faces.join("\n")}\n` : ""}:root { ${vars} color-scheme: ${dark ? "dark" : "light"};${rootSize ? ` font-size: ${rootSize};` : ""} }\n${PAGE_BASE_CSS}</style>` +
    `</head><body>${html}</body></html>`
  );
}

/** The classes the base offers, as `pages.guide` names them (a test keeps them in the CSS). */
export const GUIDE_CLASSES = [
  "note",
  "ok",
  "warn",
  "danger",
  "wait",
  "badge",
  "info",
  "neutral",
  "grid",
  "card",
  "cols",
  "kv",
  "steps",
  "bars",
  "muted",
  "small",
  "mono",
  "lead",
  "narrow",
  "line",
  "fill-muted",
  "tone-ok",
  "tone-warn",
  "tone-danger",
  "tone-wait",
  "tone-info",
] as const;

/**
 * dev-hub's look for pages: the app's type, tokens, tables and a few classes. The body fills
 * the pane (T-91): a page sets its own width, or takes the app's centred column with `narrow`
 * (`--container-content` in core/ui/theme.css, T-80).
 */
export const PAGE_BASE_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html { background: var(--background); color: var(--foreground); }
body {
  margin: 0; padding: 16px 24px 32px;
  font: 0.875rem/1.5 var(--font-sans, ui-sans-serif, system-ui, sans-serif);
  -webkit-font-smoothing: antialiased; overflow-wrap: anywhere;
}
.narrow { max-width: 60rem; margin-inline: auto; }
h1, h2, h3, h4 { font-family: var(--font-heading, inherit); font-weight: var(--font-weight-semibold, 600); line-height: 1.3; margin: 1.5em 0 0.5em; }
h1 { font-size: 1.25rem; margin-top: 0.25em; }
h2 { font-size: 1rem; padding-bottom: 4px; border-bottom: 1px solid var(--border); }
h3 { font-size: 0.875rem; }
h4 { font-size: 0.75rem; color: var(--muted-foreground); text-transform: uppercase; letter-spacing: 0.04em; }
p, ul, ol, dl, table, pre, blockquote, figure, details, .grid, .cols, .bars, .steps { margin: 0 0 12px; }
ul, ol { padding-left: 1.5em; }
li + li { margin-top: 2px; }
a { color: inherit; text-decoration: underline; text-underline-offset: 2px; text-decoration-color: var(--muted-foreground); }
a:hover { text-decoration-color: currentColor; }
hr { border: 0; border-top: 1px solid var(--border); margin: 24px 0; }
strong, b { font-weight: 600; }
.lead { font-size: 1rem; color: var(--muted-foreground); }
.muted { color: var(--muted-foreground); }
.small { font-size: 0.75rem; }
code, pre, kbd, .mono { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 0.75rem; }
:not(pre) > code { background: var(--muted); border-radius: max(0px, calc(var(--radius, 10px) - 6px)); padding: 1px 4px; }
pre { background: var(--muted); border-radius: max(0px, calc(var(--radius, 10px) - 2px)); padding: 12px; overflow-x: auto; line-height: 1.45; }
blockquote { margin-left: 0; padding-left: 12px; border-left: 2px solid var(--border); color: var(--muted-foreground); }
/* A table as wide as its content, up to the pane; wider, it scrolls inside itself (T-91). */
table { display: block; width: max-content; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 0.8125rem; }
@media print { table { display: table; width: 100%; } }
th, td { text-align: left; vertical-align: top; padding: 6px 10px; border-bottom: 1px solid var(--border); overflow-wrap: break-word; }
th { font-size: 0.75rem; font-weight: 500; color: var(--muted-foreground); background: var(--muted); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
figure { margin-left: 0; margin-right: 0; }
figcaption { font-size: 0.75rem; color: var(--muted-foreground); margin-top: 4px; }
img, svg, video { max-width: 100%; height: auto; }
video { display: block; }
/* An svg with only a viewBox stops at the width pages had before T-91; a \`width\` sets its own. */
svg:not([width]) { max-width: min(100%, 60rem); }
svg { color: var(--foreground); font: 0.75rem var(--font-sans, ui-sans-serif, system-ui, sans-serif); }
svg text { fill: currentColor; }
details { border: 1px solid var(--border); border-radius: max(0px, calc(var(--radius, 10px) - 2px)); padding: 8px 12px; }
summary { cursor: pointer; font-weight: 500; }
details[open] > summary { margin-bottom: 8px; }

.note, .ok, .warn, .danger, .wait {
  border-radius: max(0px, calc(var(--radius, 10px) - 2px)); padding: 8px 12px; margin: 0 0 12px;
  background: var(--status-info-soft); color: var(--foreground);
  border-left: 3px solid var(--status-info);
}
.ok { background: var(--status-success-soft); border-left-color: var(--status-success); }
.warn { background: var(--status-warning-soft); border-left-color: var(--status-warning); }
.danger { background: var(--status-danger-soft); border-left-color: var(--status-danger); }
.wait { background: var(--status-waiting-soft); border-left-color: var(--status-waiting); }
.note > :last-child, .ok > :last-child, .warn > :last-child, .danger > :last-child, .wait > :last-child { margin-bottom: 0; }

.badge {
  display: inline-block; font-size: 0.75rem; font-weight: 500; line-height: 1.5;
  padding: 0 6px; border-radius: max(0px, calc(var(--radius, 10px) - 4px)); border-left: 0; margin: 0;
  background: var(--status-neutral-soft); color: var(--status-neutral);
}
.badge.ok { background: var(--status-success-soft); color: var(--status-success); }
.badge.warn { background: var(--status-warning-soft); color: var(--status-warning); }
.badge.danger { background: var(--status-danger-soft); color: var(--status-danger); }
.badge.wait { background: var(--status-waiting-soft); color: var(--status-waiting); }
.badge.info { background: var(--status-info-soft); color: var(--status-info); }
.badge.neutral { background: var(--status-neutral-soft); color: var(--status-neutral); }

.grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); }
.cols { display: grid; gap: 24px; grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr)); }
.card { border: 1px solid var(--border); border-radius: var(--radius, 10px); padding: 12px; background: var(--card); color: var(--card-foreground); }
.card > :first-child { margin-top: 0; }
.card > :last-child { margin-bottom: 0; }

.kv { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; }
.kv dt { color: var(--muted-foreground); }
.kv dd { margin: 0; }

.steps { list-style: none; padding: 0; counter-reset: step; }
.steps > li { counter-increment: step; position: relative; padding: 0 0 12px 32px; margin: 0; }
.steps > li::before {
  content: counter(step); position: absolute; left: 0; top: 0;
  width: 22px; height: 22px; border-radius: 999px; text-align: center;
  font-size: 0.75rem; line-height: 22px; font-weight: 500;
  background: var(--muted); color: var(--foreground);
}
.steps > li:not(:last-child)::after {
  content: ""; position: absolute; left: 10.5px; top: 26px; bottom: 2px; border-left: 1px solid var(--border);
}

.bars { display: grid; gap: 6px; }
.bars > div {
  display: grid; grid-template-columns: minmax(6rem, 12rem) 1fr auto; align-items: center; gap: 8px;
  font-size: 0.8125rem;
}
.bars > div > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bars > div::after {
  content: ""; grid-column: 2; grid-row: 1; height: 10px; border-radius: max(0px, calc(var(--radius, 10px) - 7px));
  width: var(--v, 0%); background: var(--bar, var(--status-info));
}
.bars > div > b { grid-column: 3; font-weight: 500; font-variant-numeric: tabular-nums; }
.bars > div.ok { --bar: var(--status-success); }
.bars > div.warn { --bar: var(--status-warning); }
.bars > div.danger { --bar: var(--status-danger); }
.bars > div.wait { --bar: var(--status-waiting); }
.bars > div.neutral { --bar: var(--status-neutral); }
.bars > div.ok, .bars > div.warn, .bars > div.danger, .bars > div.wait {
  background: none; border: 0; padding: 0; margin: 0;
}

svg .line { stroke: var(--border); fill: none; }
svg .fill-muted { fill: var(--muted); }
svg .tone-ok { fill: var(--status-success); stroke: var(--status-success); }
svg .tone-warn { fill: var(--status-warning); stroke: var(--status-warning); }
svg .tone-danger { fill: var(--status-danger); stroke: var(--status-danger); }
svg .tone-wait { fill: var(--status-waiting); stroke: var(--status-waiting); }
svg .tone-info { fill: var(--status-info); stroke: var(--status-info); }
`;
