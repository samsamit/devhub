// A live mention's chip (docs/specs/mentions.md 1): one anatomy for every
// kind, so a ticket's chip and a path's line up in a chat by construction.
// Inline in the text: a small icon, the label, a short status when it has
// one. Hovering or focusing it opens a card with its title, a few facts and
// its actions; clicking it does its main action: `view` opens in the right
// pane (Alt-click: the center), `onOpen` does one thing of its own; a chip with
// both says which its click does (`clickRuns`). Right-click,
// the ContextMenu key and Shift+F10 open a menu with the open actions and Copy
// link (T-64). A chip with nothing to do (a path that doesn't exist) is plain
// text with its card and the menu's Copy link.

import {
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { LinkIcon, PanelRightIcon, SquareArrowOutUpRightIcon, type LucideIcon } from "lucide-react";
import type { ViewRef } from "../../client/feature-ui.ts";
import { MentionLinkContext } from "../../client/mention-link.ts";
import { usePaneId } from "../../client/chat-targets.ts";
import { openMention, useMentionChat } from "../../client/mentions.ts";
import { focusPane } from "../../client/shell.ts";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "../components/context-menu.tsx";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../components/hover-card.tsx";
import { cn } from "../lib/utils.ts";
import { ContextActionItems, useDeferred, type RowAction } from "./RowMenus.tsx";

export type MentionFact = { label: string; value: ReactNode };

export type MentionChipProps = {
  icon?: ComponentType<{ className?: string }>;
  /** What the chat shows for it: the link's text, or the chip's own words. */
  label: ReactNode;
  /** A short live status after the label (e.g. "Needs you"), with its tone's text class. */
  status?: { label: string; tone?: string };
  /** The card's heading, e.g. the ticket's title. */
  title: ReactNode;
  /** One line under the heading, muted (e.g. the project). */
  detail?: ReactNode;
  facts?: MentionFact[];
  /** Buttons at the card's foot (e.g. Answer, Show in Finder). */
  actions?: ReactNode;
  /**
   * The view the chip names: a click opens it in the right pane (replacing
   * the chat there, whose history brings it back), Alt-click in the center.
   */
  view?: ViewRef;
  /** An action of its own (not a view), e.g. reveal a path or open a file in an editor. */
  onOpen?: () => void;
  /**
   * With both a `view` and an `onOpen`: which one a click does; `view` by default. Alt-click
   * always opens the view in the center, and the menu has both, the click's first.
   */
  clickRuns?: "view" | "onOpen";
  /** What the menu calls `onOpen`'s action; "Open" by default. */
  openMenuLabel?: string;
  /** The icon of `onOpen`'s item; the arrow out by default. */
  openMenuIcon?: LucideIcon;
  /** Said beside the chip while its action is under way ("Opening…"). */
  busy?: string;
  /** The chip's accessible name when it opens something, e.g. "Open ticket T-12". */
  openLabel?: string;
  /** Called when the card opens, e.g. to ask again whether a path exists. */
  onPeek?: () => void;
  /** Gone or not found: muted, with the card saying so. */
  missing?: boolean;
  className?: string;
};

// Below Tailwind's `md` the right pane covers the center (web's `useNarrow`, which core can't import).
const NARROW = "(max-width: 767px)";
const subscribeNarrow = (onChange: () => void) => {
  const list = matchMedia(NARROW);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
};
const useNarrowScreen = () =>
  useSyncExternalStore(
    subscribeNarrow,
    () => matchMedia(NARROW).matches,
    () => false,
  );

/** A native `contextmenu` this soon after the key raised one is the same press (Windows' menu key, Firefox). */
const SAME_PRESS_MS = 300;
/** How long "Copied" shows on the chip. */
const COPIED_MS = 1500;

// select-text: the menu's trigger is select-none, which would drop a chip out
// of a selection and its text from a copied message.
const chip =
  "inline-flex select-text max-w-full items-baseline gap-1 rounded-md border border-border bg-muted/50 px-1 " +
  "align-baseline text-[0.92em] leading-snug text-foreground [&_code]:bg-transparent [&_code]:p-0";

export function MentionChip({
  icon: Icon,
  label,
  status,
  title,
  detail,
  facts = [],
  actions,
  view,
  onOpen,
  clickRuns = view ? "view" : "onOpen",
  openMenuLabel = "Open",
  openMenuIcon = SquareArrowOutUpRightIcon,
  busy,
  openLabel,
  onPeek,
  missing = false,
  className,
}: MentionChipProps) {
  // Closed by a click, so the card doesn't sit over what the click opened; the
  // focus the click leaves on the chip doesn't open it again until the
  // pointer or focus leaves.
  const [open, setOpen] = useState(false);
  // A hover's open timer can still fire after the click, once focus has moved
  // to what it opened: opens are ignored for a moment after it too.
  const clicked = useRef(false);
  const quietUntil = useRef(0);
  // The card stays shut while the menu is open (a quick right-click's hover
  // timer would open it over the menu), and for a moment after, while focus
  // returns to the chip.
  const menuOpen = useRef(false);
  const settle = () => {
    if (Date.now() >= quietUntil.current) clicked.current = false;
  };
  const link = useContext(MentionLinkContext);
  const chat = useMentionChat();
  const pane = usePaneId();
  const narrow = useNarrowScreen();
  const openable = !missing && (view !== undefined || onOpen !== undefined);
  const { defer, onCloseAutoFocus } = useDeferred();
  const [note, setNote] = useState<string | null>(null);
  const noted = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const say = (text: string) => {
    setNote(text);
    clearTimeout(noted.current);
    noted.current = setTimeout(() => setNote(null), COPIED_MS);
  };
  const copy = () => {
    if (!link) return;
    const done = navigator.clipboard?.writeText(link);
    if (!done) return say("Couldn't copy the link");
    done.then(
      () => say("Copied"),
      () => say("Couldn't copy the link"),
    );
  };
  // An open item runs once the menu has closed and puts focus into the pane it
  // opened (RowMenus' afterClose), so it doesn't fall to the page.
  const openAt = (center: boolean) => () => {
    openMention(view!, { altKey: center }, { chat, pane });
    requestAnimationFrame(() => focusPane(center ? "center" : "right"));
  };
  const viewActions: RowAction[] = view
    ? [
        {
          type: "item",
          label: "Open on the right",
          icon: PanelRightIcon,
          afterClose: true,
          onSelect: openAt(false),
        },
        ...(narrow
          ? []
          : [
              {
                type: "item" as const,
                label: "Open in the center",
                icon: SquareArrowOutUpRightIcon,
                shortcut: "alt+click",
                afterClose: true,
                onSelect: openAt(true),
              },
            ]),
      ]
    : [];
  const ownActions: RowAction[] = onOpen
    ? [{ type: "item", label: openMenuLabel, icon: openMenuIcon, onSelect: onOpen }]
    : [];
  const actionsList: RowAction[] = !openable
    ? []
    : clickRuns === "view"
      ? [...viewActions, ...ownActions]
      : [...ownActions, ...viewActions];
  if (link) {
    if (actionsList.length > 0) actionsList.push({ type: "separator" });
    actionsList.push({ type: "item", label: "Copy link", icon: LinkIcon, onSelect: copy });
  }
  // The ContextMenu key and Shift+F10 raise `contextmenu` in Chrome and Firefox
  // but with no sure position (Firefox gives 0,0), so the key opens the menu
  // itself, beside the chip; the native one that follows the same press is dropped.
  const keyAt = useRef(0);
  const raising = useRef(false);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    keyAt.current = Date.now();
    raising.current = true;
    try {
      event.currentTarget.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left,
          clientY: rect.bottom,
        }),
      );
    } finally {
      raising.current = false;
    }
  };
  const onContextMenu = (event: { preventDefault: () => void }) => {
    if (!raising.current && Date.now() - keyAt.current < SAME_PRESS_MS) event.preventDefault();
  };
  const said = busy ?? note;
  const inner = (
    <>
      {Icon && <Icon className="size-3 shrink-0 self-center text-muted-foreground" />}
      <span className={cn("min-w-0 truncate", missing && "text-muted-foreground line-through")}>
        {label}
      </span>
      {status && (
        <span className={cn("shrink-0 text-xs font-medium", status.tone)}>{status.label}</span>
      )}
      {said && <span className="shrink-0 text-xs text-muted-foreground">{said}</span>}
    </>
  );
  const ariaLabel = openLabel && status ? `${openLabel}, ${status.label}` : openLabel;
  return (
    <ContextMenu
      onOpenChange={(next) => {
        menuOpen.current = next;
        if (next) setOpen(false);
        else quietUntil.current = Date.now() + 1000;
      }}
    >
      <HoverCard
        open={open}
        onOpenChange={(next) => {
          if (next && (menuOpen.current || clicked.current || Date.now() < quietUntil.current)) {
            return;
          }
          setOpen(next);
          if (next) onPeek?.();
        }}
        openDelay={250}
        closeDelay={150}
      >
        <HoverCardTrigger asChild>
          <ContextMenuTrigger asChild onKeyDown={onKeyDown} onContextMenu={onContextMenu}>
            {openable ? (
              <button
                type="button"
                aria-label={ariaLabel}
                aria-keyshortcuts="Shift+F10"
                onClick={(event) => {
                  clicked.current = true;
                  quietUntil.current = Date.now() + 1000;
                  setOpen(false);
                  if (view && (clickRuns === "view" || event.altKey))
                    openMention(view, event, { chat, pane });
                  else onOpen?.();
                }}
                onPointerLeave={() => {
                  clicked.current = false;
                }}
                onBlur={settle}
                className={cn(
                  chip,
                  "cursor-pointer hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  className,
                )}
              >
                {inner}
              </button>
            ) : (
              <span
                tabIndex={0}
                aria-keyshortcuts="Shift+F10"
                className={cn(chip, "border-dashed", className)}
              >
                {inner}
              </span>
            )}
          </ContextMenuTrigger>
        </HoverCardTrigger>
        <HoverCardContent align="start" className="flex w-72 flex-col gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="font-medium wrap-break-word">{title}</p>
            {detail && <p className="text-xs wrap-break-word text-muted-foreground">{detail}</p>}
          </div>
          {facts.length > 0 && (
            <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
              {facts.map((fact) => (
                <div key={fact.label} className="contents">
                  <dt className="text-muted-foreground">{fact.label}</dt>
                  <dd className="min-w-0 wrap-break-word">{fact.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {actions && (
            // An action closes the card too (its click bubbles here after the button's own).
            <div
              role="group"
              aria-label="Actions"
              className="flex flex-wrap gap-1.5 pt-0.5"
              onClick={() => setOpen(false)}
            >
              {actions}
            </div>
          )}
        </HoverCardContent>
      </HoverCard>

      <ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}>
        <ContextActionItems actions={actionsList} defer={defer} />
      </ContextMenuContent>
      <span role="status" className="sr-only">
        {said}
      </span>
    </ContextMenu>
  );
}
