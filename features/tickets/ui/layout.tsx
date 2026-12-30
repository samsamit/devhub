// A ticket's layout drawn (T-19, docs/specs/ticket-layouts.md 3): the one
// renderer of the board's card and the sidebar's row. `core/ui`'s Item on
// the clickable element: the title's row sets its places (lead: ItemMedia,
// main: ItemContent, `frame.ts`), its trail ending the title's own line so
// every other row takes the whole width (T-113); every other row is a line in
// the main column that never wraps. Each item is a part drawn by its
// element (`Part`), shown when its conditions hold. As the layout narrows
// (its own width, never the window's), `fit` shrinks items to their compact
// form and then hides them, lowest priority first. Widths come from a
// ResizeObserver on the layout and its lines, and from an invisible copy of
// every item in both forms. Every item that shows stays in the tooltip and
// in the screen readers' text; what is drawn is for the eye.

import {
  elementsFor,
  nameLabel,
  shownLayout,
  supports,
  useBadges,
  useCustomisation,
  useItem,
  type LayoutItem,
  type LayoutOption,
  type LayoutTone,
  type ShownItem,
  type Tone,
} from "@dev-hub/core/client";
import {
  Button,
  cn,
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@dev-hub/core/ui";
import { CircleDotIcon, ExternalLinkIcon, LinkIcon, TagIcon, TextIcon } from "lucide-react";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type MouseEvent,
  type RefObject,
} from "react";
import type { Ticket } from "../contract.ts";
import { isDrawnPart, TICKET_ELEMENTS, TITLE, type CardDoc } from "../layouts.ts";
import { fieldValue, type Structure } from "../structure.ts";
import type { Summary } from "./apply.ts";
import { summariesStore } from "./data.ts";
import { fit, type Form, type Measured } from "./fit.ts";
import { beside, frameOf } from "./frame.ts";
import { SIGNAL_TONE, SignalIcon, signalOf, summaryLabel, type Signal } from "./status.tsx";
import {
  factsOf,
  partsOf,
  sessionsValue,
  SUMMARY_SUBJECTS,
  unreadValue,
  useStructure,
} from "./views.ts";

/** A tone's text and soft fill: core's status tokens, the only styling a document picks (9.1). */
export const TONE_CLASS: Record<Tone, string> = {
  neutral: "rounded-sm bg-status-neutral-soft px-1 text-status-neutral",
  info: "rounded-sm bg-status-info-soft px-1 text-status-info",
  success: "rounded-sm bg-status-success-soft px-1 text-status-success",
  warning: "rounded-sm bg-status-warning-soft px-1 text-status-warning",
  danger: "rounded-sm bg-status-danger-soft px-1 text-status-danger",
  waiting: "rounded-sm bg-status-waiting-soft px-1 text-status-waiting",
};

/** A tone as text colour (text, chip, dot, icon); auto leaves the row's colour. */
const TONE_TEXT: Record<LayoutTone, string> = {
  auto: "",
  neutral: "text-status-neutral",
  info: "text-status-info",
  success: "text-status-success",
  warning: "text-status-warning",
  danger: "text-status-danger",
  waiting: "text-status-waiting",
  muted: "text-muted-foreground",
};

const SIZE = { xs: "text-xs", sm: "text-sm", base: "text-base" } as const;
const WEIGHT = { normal: "", medium: "font-medium", semibold: "font-semibold" } as const;
const DOT_SIZE = { xs: "size-2", sm: "size-2.5", base: "size-3" } as const;

/** A badge's look: soft (a tone's text on its fill) or outline, in a tone. */
function pill(tone: Exclude<LayoutTone, "auto">, style: LayoutItem["style"]): string {
  if (style === "outline") return cn("rounded-sm border border-current px-1", TONE_TEXT[tone]);
  return tone === "muted" ? "rounded-sm bg-muted px-1 text-muted-foreground" : TONE_CLASS[tone];
}

/** A sessions signal as a tone, for auto on a badge. */
const STATUS_TONE: Record<Signal, Tone> = {
  running: "info",
  unread: "info",
  waiting: "waiting",
  error: "danger",
};

/** The ticket's source while it keeps the ticket in step; null for a local or detached one. */
export const liveSource = (ticket: Ticket) => (ticket.source?.live ? ticket.source : null);

/** Where a key comes from, for its tooltip; undefined for a local ticket. */
export function sourceTitle(ticket: Ticket): string | undefined {
  const source = ticket.source;
  if (!source) return undefined;
  return source.live
    ? `Kept in step with ${source.label}`
    : `No longer in ${source.label}${source.note ? `: ${source.note}` : ""}`;
}

/** The state's words as a part shows them. */
const stateText = (ticket: Ticket) =>
  `${nameLabel(ticket.state)}${ticket.stateKnown ? "" : " (unknown)"}`;

const fieldOf = (structure: Structure, part: string) =>
  structure.fields.find((f) => `field.${f.name}` === part);

/** Each field part's type, as core's `partTypes` gives it. */
const partTypes = (structure: Structure) =>
  Object.fromEntries(structure.fields.map((f) => [`field.${f.name}`, f.type]));

/**
 * The item as it draws: an element its part no longer allows (a field made a
 * choice since) gives way to the part's first, and options that element
 * doesn't support are dropped.
 */
export function drawn(item: LayoutItem, structure: Structure): LayoutItem {
  // A part another feature draws keeps what core checked it against.
  if (isDrawnPart(item.part)) return item;
  const allowed = elementsFor({ elements: TICKET_ELEMENTS }, item.part, partTypes(structure));
  const element = allowed.includes(item.element) ? item.element : allowed[0]!;
  if (element === item.element) return item;
  const next: Record<string, unknown> = { part: item.part, element };
  for (const [key, value] of Object.entries(item)) {
    if (key === "part" || key === "element") continue;
    const kept = key === "when" || key === "priority";
    if (kept || supports({ title: TITLE }, item.part, element, key as LayoutOption))
      next[key] = value;
  }
  return next as LayoutItem;
}

/**
 * What an item says in words, for the tooltip and screen readers (T-12): the
 * key, the state, the sessions' summary, "Label: value" for a field; "" when
 * it draws nothing.
 */
export function itemText(
  part: string,
  ticket: Ticket,
  structure: Structure,
  summary: Summary | undefined,
): string {
  if (part === "key") return ticket.key;
  if (part === "state") return stateText(ticket);
  if (part === "sessions") return summaryLabel(summary);
  const field = fieldOf(structure, part);
  const value =
    field && field.type !== "markdown" ? fieldValue(ticket.fields, field.name) : undefined;
  return field && value ? `${field.label}: ${value}` : "";
}

/** Whether a value is a web address a link may open. */
const isWeb = (value: string) => /^https?:\/\//i.test(value);

/**
 * A link's click: it opens in a new tab and stops there, so the card or row
 * (a button) doesn't open the ticket too.
 */
const opens = (href: string) => (e: MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
  window.open(href, "_blank", "noopener,noreferrer");
};

const FIELD_ICON: Record<string, ComponentType<{ className?: string }>> = {
  text: TextIcon,
  choice: TagIcon,
  link: LinkIcon,
};

/**
 * One item of a layout: its part drawn by its element and options; nothing
 * for a part it doesn't know or that has no value. `compact` is its form for
 * a narrow row (T-12): sessions a dot, the state cut to a short label, a
 * choice a one-letter chip, other text cut short; the key has none.
 */
export function Part(props: {
  item: LayoutItem;
  ticket: Ticket;
  structure: Structure;
  form?: "full" | "compact";
}) {
  const { ticket, structure } = props;
  const item = drawn(props.item, structure);
  const compact = props.form === "compact";
  if (item.part === TITLE) return null;
  if (isDrawnPart(item.part))
    return <DrawnPart item={item} ticketId={ticket.id} form={compact ? "compact" : "full"} />;
  if (item.part === "sessions")
    return <SessionsItem item={item} ticketId={ticket.id} compact={compact} />;
  const field = fieldOf(structure, item.part);
  const isKey = item.part === "key";
  const content = isKey
    ? { name: "Key", text: ticket.key, title: sourceTitle(ticket) }
    : item.part === "state"
      ? { name: "State", text: stateText(ticket), title: stateText(ticket) }
      : field && field.type !== "markdown"
        ? { name: field.label, text: fieldValue(ticket.fields, field.name) ?? "", title: "" }
        : null;
  if (!content || !content.text) return null;
  const said = `${content.name}: ${content.text}`;
  const words = item.label ? said : content.text;
  const title = content.title || (field ? said : undefined);
  const tone = item.tone ?? "auto";
  const element = item.element;
  const text = cn(SIZE[item.size ?? "xs"], WEIGHT[item.weight ?? "normal"]);
  const toned =
    element === "badge" ? pill(tone === "auto" ? "neutral" : tone, item.style) : TONE_TEXT[tone];
  const base = isKey
    ? // A minimum width, so titles after T-1 and T-12 start at the same place.
      cn(
        "min-w-8 shrink-0 tabular-nums",
        // A detached ticket's key reads quieter: it is no longer kept in step.
        ticket.source && !ticket.source.live && "italic opacity-70",
      )
    : "min-w-0 truncate";
  // A long label truncates; the compact one is cut to a few letters.
  const cut =
    compact && !isKey && (item.part === "state" ? "max-w-12 shrink-0" : "max-w-16 shrink-0");

  if (element === "dot" || (compact && field?.type === "choice")) {
    if (element === "dot") {
      return (
        <span
          role="img"
          aria-label={said}
          title={said}
          className={cn(
            DOT_SIZE[item.size ?? "xs"],
            "shrink-0 rounded-full bg-current",
            TONE_TEXT[tone === "auto" ? "neutral" : tone],
          )}
        />
      );
    }
    return (
      <span
        role="img"
        aria-label={said}
        title={said}
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-xs font-medium",
          tone === "auto" || tone === "muted" ? "bg-muted text-muted-foreground" : TONE_CLASS[tone],
        )}
      >
        {content.text.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  const href = field?.type === "link" && isWeb(content.text) ? content.text : null;
  if (href && element === "icon") {
    // The icon alone (T-23): the field's name for screen readers, the URL on hover.
    return (
      <span
        role="link"
        className={cn(
          "inline-flex min-w-0 shrink-0 items-center gap-1 hover:text-primary",
          text,
          TONE_TEXT[tone],
        )}
        title={href}
        aria-label={content.name}
        onClick={opens(href)}
      >
        <ExternalLinkIcon aria-hidden className="size-3.5 shrink-0" />
        {item.label && <span className="truncate">{content.name}</span>}
      </span>
    );
  }
  if (href && (element === "link" || element === "badge")) {
    // A web link reads as its field's name, not a cut-off URL. The card is a button, so this
    // is no nested <a>: a click opens it, and the ticket page holds it as a real link.
    return (
      <span
        role="link"
        className={cn(
          "inline-flex min-w-0 shrink-0 items-center gap-0.5 hover:underline",
          text,
          item.mono && "font-mono",
          element === "badge" ? toned : tone === "auto" ? "text-primary" : toned,
        )}
        title={href}
        aria-label={said}
        onClick={opens(href)}
      >
        <span className="truncate">{item.label ? said : content.name}</span>
        <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
      </span>
    );
  }
  const source = isKey && element === "link" ? ticket.source : null;
  if (source?.url && isWeb(source.url)) {
    // The key opening its source (T-23), in the key's own look; a local ticket's is text.
    return (
      <span
        role="link"
        className={cn(base, text, item.mono && "font-mono", toned, "hover:underline")}
        title={source.url}
        aria-label={`${ticket.key} in ${source.label}`}
        onClick={opens(source.url)}
      >
        {words}
      </span>
    );
  }
  if (element === "chip" || element === "icon") {
    const Icon = item.part === "state" ? CircleDotIcon : FIELD_ICON[field?.type ?? ""];
    return (
      <span
        className={cn(
          "inline-flex min-w-0 items-center gap-1",
          text,
          element === "icon" && TONE_TEXT[tone],
          cut,
        )}
        title={title}
      >
        {element === "chip" ? (
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full bg-current",
              TONE_TEXT[tone === "auto" ? "neutral" : tone],
            )}
          />
        ) : (
          Icon && <Icon aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 truncate">{words}</span>
      </span>
    );
  }
  return (
    <span className={cn(base, text, item.mono && "font-mono", toned, cut)} title={title}>
      {words}
    </span>
  );
}

/**
 * The outlet a part another feature adds draws through (T-24): that feature's UI registers
 * `badges: [{ on: "tickets.part:<part>", Badge }]`, and its Badge takes these props.
 */
export const partOutlet = (part: string) => `tickets.part:${part}`;
export type DrawnPartProps = {
  /** The ticket's id. */
  id: string;
  /** Always true: on a card or row the part sits inside the ticket's button. */
  passive: true;
  /**
   * compact: the part's short form for a narrow row; words: what it says as plain text, for
   * the layout's tooltip and screen readers (nothing when it shows nothing).
   */
  form: "full" | "compact" | "words";
  size: NonNullable<LayoutItem["size"]>;
  /** auto: the part's own colour. */
  tone: LayoutTone;
};

/** A part another feature draws, through its outlet; nothing while that feature's UI isn't there. */
function DrawnPart(props: { item: LayoutItem; ticketId: string; form: DrawnPartProps["form"] }) {
  const Drawn = useBadges(partOutlet(props.item.part))[0] as
    | ComponentType<DrawnPartProps>
    | undefined;
  if (!Drawn) return null;
  return (
    <Drawn
      id={props.ticketId}
      passive
      form={props.form}
      size={props.item.size ?? "xs"}
      tone={props.item.tone ?? "auto"}
    />
  );
}

/** The sessions part: its own ticket's summary only (the most urgent status); nothing while none is busy. */
function SessionsItem(props: { item: LayoutItem; ticketId: string; compact: boolean }) {
  const { item, compact } = props;
  const summary = useItem(summariesStore, props.ticketId);
  const signal = signalOf(summary);
  if (!signal) return null;
  const label = summaryLabel(summary);
  const tone = item.tone ?? "auto";
  const status = SIGNAL_TONE[signal];
  const colour = tone === "auto" ? status : TONE_TEXT[tone];
  const words = item.label ? `Sessions: ${label}` : label;
  // Unread as an icon is the dot alone, as a session's row marks it (T-113): small beside the
  // title. Its words reach screen readers through the layout's own text; the eye gets them on hover.
  if (item.element === "icon" && signal === "unread" && !compact) {
    return (
      <span title={words} className="flex size-3.5 shrink-0 items-center justify-center">
        <span className={cn("size-2 rounded-full bg-current", colour)} />
      </span>
    );
  }
  if (compact || item.element === "dot") {
    // A tone's fill and padding give way: the dot is its text colour.
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={cn(DOT_SIZE[item.size ?? "xs"], "shrink-0 rounded-full bg-current", colour)}
      />
    );
  }
  const text = cn(SIZE[item.size ?? "xs"], WEIGHT[item.weight ?? "normal"]);
  if (item.element === "chip") {
    return (
      <span className={cn("inline-flex shrink-0 items-center gap-1", text)}>
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full bg-current", colour)} />
        {words}
      </span>
    );
  }
  if (item.element === "text") return <span className={cn("shrink-0", text, colour)}>{words}</span>;
  const badge =
    item.element === "badge"
      ? pill(tone === "auto" ? STATUS_TONE[signal] : tone, item.style)
      : colour;
  return (
    <span className={cn("flex shrink-0 items-center gap-1", text, badge)}>
      <SignalIcon signal={signal} />
      {words}
    </span>
  );
}

/** The title: its lines (two by default) and its own options; the row's size and weight otherwise. */
function Title({ item, ticket, grow }: { item: LayoutItem; ticket: Ticket; grow: boolean }) {
  return (
    <span
      className={cn(
        item.lines === 1 ? "truncate" : "line-clamp-2",
        item.size && item.size !== "sm" && SIZE[item.size],
        item.weight && WEIGHT[item.weight],
        item.mono && "font-mono",
        TONE_TEXT[item.tone ?? "auto"],
        // Items fit shrinks leave it about TITLE_MIN; it gives way to items kept whole.
        grow && "min-w-0 flex-1",
      )}
    >
      {ticket.title}
    </span>
  );
}

/** The item kind other features mark a ticket's card with (`tickets.card`): a short line under it. */
export const CARD_BADGES = "tickets.card";

export function CardMarks({ ticketId }: { ticketId: string }) {
  const badges = useBadges(CARD_BADGES);
  return badges.map((Badge, i) => <Badge key={i} id={ticketId} passive />);
}

/** The gap between items (gap-2), and about the layout's own padding (a card's is up to 6px more). */
const GAP = 8;
const CHROME = 12;
/** Items beside the title take at most this share of the layout, and leave the title this much. */
const BESIDE_SHARE = 0.4;
const TITLE_MIN = 96;

type Widths = { root: number; lines: Record<string, number> };

/** The layout's and its lines' widths, kept current by a ResizeObserver; `lines` names the lines drawn. */
function useWidths(root: RefObject<HTMLElement | null>, lines: string): Widths {
  const [widths, setWidths] = useState<Widths>({ root: 0, lines: {} });
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const all = () => [...el.querySelectorAll<HTMLElement>("[data-fit=meta]")];
    const read = () => {
      const next: Widths = {
        root: el.clientWidth,
        lines: Object.fromEntries(all().map((l) => [l.dataset.line ?? "", l.clientWidth])),
      };
      setWidths((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    for (const e of [el, ...all()]) observer.observe(e);
    return () => observer.disconnect();
  }, [root, lines]);
  return widths;
}

/**
 * Each item's widths from the invisible copy, read after every render (a layout renders when
 * its ticket does) and when an item's copy changes size on its own (a part another feature
 * draws, once its data arrives).
 */
function useMeasured(
  layer: RefObject<HTMLElement | null>,
  items: string,
): { measured: Map<string, Measured>; drawnWords: Map<string, string> } {
  const [measured, setMeasured] = useState(() => new Map<string, Measured>());
  const [drawnWords, setDrawnWords] = useState(() => new Map<string, string>());
  const read = useCallback(() => {
    const said = new Map<string, string>();
    for (const el of layer.current?.querySelectorAll<HTMLElement>("[data-words]") ?? [])
      if (el.textContent) said.set(el.dataset.words!, el.textContent);
    setDrawnWords((old) =>
      said.size === old.size && [...said].every(([k, w]) => old.get(k) === w) ? old : said,
    );
    const next = new Map<string, Measured>();
    for (const el of layer.current?.querySelectorAll<HTMLElement>("[data-measure]") ?? []) {
      const key = el.dataset.part!;
      const at = next.get(key) ?? { full: 0 };
      if (el.dataset.measure === "full") at.full = el.offsetWidth;
      else at.compact = el.offsetWidth;
      next.set(key, at);
    }
    setMeasured((old) => {
      const same =
        next.size === old.size &&
        [...next].every(([k, m]) => {
          const was = old.get(k);
          return was?.full === m.full && was.compact === m.compact;
        });
      return same ? old : next;
    });
  }, [layer]);
  useLayoutEffect(read);
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    for (const e of el.querySelectorAll<HTMLElement>("[data-measure], [data-words]"))
      observer.observe(e);
    return () => observer.disconnect();
  }, [layer, read, items]);
  return { measured, drawnWords };
}

/** Whether a layout's conditions test this subject: only then does it listen to it. */
const layoutTests = (doc: CardDoc, subject: string) =>
  doc.rows.some((r) =>
    [r.when, ...[...r.left, ...r.center, ...r.right].map((i) => i.when)].some((when) =>
      (when ?? []).some((c) => c.on === subject),
    ),
  );

/** Items with no compact form: their full one is all they have. */
const hasCompact = (item: LayoutItem) => item.part !== "key" && item.element !== "dot";

const noParts: readonly string[] = [];

/**
 * A ticket drawn by a layout document: Item on the clickable element (a
 * ghost Button). The lead column is there only while it holds something.
 * `rowGap` is the space between its rows (none in the sidebar). The rest of the
 * props go to the Button (the board's drag listeners, the click).
 */
export function TicketLayout({
  ticket,
  doc,
  place,
  omit = noParts,
  rowGap,
  className,
  ref: outer,
  ...button
}: {
  ticket: Ticket;
  doc: CardDoc;
  place: "card" | "row";
  /** Parts this place leaves out (on the board the column already says the state). */
  omit?: readonly string[];
  rowGap?: string;
} & ComponentProps<typeof Button>) {
  const structure = useStructure(ticket.projectId);
  // The parts running features add to this place and draw themselves (T-24).
  const offered = useCustomisation(ticket.projectId, "tickets", place)?.parts;
  const listens = SUMMARY_SUBJECTS.some((subject) => layoutTests(doc, subject));
  const sessions = useItem(summariesStore, listens ? ticket.id : "", sessionsValue);
  const unread = useItem(summariesStore, listens ? ticket.id : "", unreadValue);
  const frame = useMemo(() => {
    const facts = factsOf(ticket, structure, sessions, unread);
    const added = (offered ?? []).filter(isDrawnPart);
    const parts = [...partsOf(structure, "card"), ...added].filter((p) => !omit.includes(p));
    return frameOf(shownLayout(doc.rows, facts, parts));
  }, [ticket, structure, sessions, unread, doc, omit, offered]);
  const titleItem = frame.title ?? { part: TITLE, element: "text", key: "title" };
  const others = [...frame.above, ...frame.below];
  const lineItems = (r: (typeof others)[number]) => [...r.left, ...r.center, ...r.right];
  const all = [...beside(frame), ...others.flatMap(lineItems)];
  // The words of every item, for the tooltip and screen readers; read only while one needs them.
  const summary = useItem(summariesStore, all.some((p) => p.part === "sessions") ? ticket.id : "");
  // The key leads the tooltip's first line and the screen readers' text already.
  const layerRef = useRef<HTMLSpanElement>(null);
  const { measured, drawnWords } = useMeasured(layerRef, all.map((p) => p.key).join(","));
  const words = all
    .filter((p) => p.part !== "key")
    .map((p) =>
      isDrawnPart(p.part)
        ? (drawnWords.get(p.key) ?? "")
        : itemText(p.part, ticket, structure, summary),
    )
    .filter(Boolean);
  const keyShown = all.some((p) => p.part === "key");

  const rootRef = useRef<HTMLButtonElement>(null);
  // The place's own ref (the board's drag handle) and the one measuring the layout, both.
  const setRoot = useCallback(
    (el: HTMLButtonElement | null) => {
      rootRef.current = el;
      if (typeof outer === "function") outer(el);
      else if (outer) outer.current = el;
    },
    [outer],
  );
  const widths = useWidths(rootRef, others.map((r) => r.row).join(","));
  // Before the layout is laid out (or where nothing lays it out), every item shows in full.
  const laidOut = widths.root > 0 && measured.size > 0;
  const forms = new Map<string, Form>();
  const fitted = (list: ShownItem[], budget: number) => {
    const out = fit(
      list.map((p) => ({ ...(measured.get(p.key) ?? { full: 0 }), priority: p.priority })),
      laidOut ? budget : null,
      GAP,
    );
    list.forEach((p, i) => forms.set(p.key, out[i]!));
  };
  const room = Math.max(0, widths.root - CHROME);
  fitted(beside(frame), Math.max(0, Math.min(room * BESIDE_SHARE, room - TITLE_MIN)));
  for (const r of others) {
    // A hidden line measures 0: once something shows on it, the layout's own width does until it is read.
    fitted(lineItems(r), widths.lines[String(r.row)] || room);
  }
  // An item that draws nothing (no urgent session) leaves no box and no gap.
  const empty = (p: ShownItem) => laidOut && measured.get(p.key)?.full === 0;
  const formOf = (p: ShownItem): Form => (empty(p) ? "hidden" : (forms.get(p.key) ?? "full"));
  const visible = (list: ShownItem[]) => list.filter((p) => formOf(p) !== "hidden");
  const draw = (list: ShownItem[], extra?: string, trail?: boolean) => (
    <Items
      trail={trail}
      list={visible(list)}
      formOf={formOf}
      ticket={ticket}
      structure={structure}
      className={extra}
    />
  );
  const line = (r: (typeof others)[number]) => (
    <ItemDescription
      key={r.row}
      // A card's line whose items all draw nothing leaves no gap; the sidebar's rows have none.
      className={cn(
        "text-muted-foreground",
        place === "card" && lineItems(r).every(empty) && "hidden",
      )}
    >
      {/* One line: what doesn't fit shrinks or hides (fit), never wraps. */}
      <span
        data-fit="meta"
        data-line={r.row}
        className="flex w-full min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap"
      >
        {draw(r.left)}
        {draw(r.center, "mx-auto")}
        {draw(r.right, "ms-auto")}
      </span>
    </ItemDescription>
  );
  const lead = visible(frame.lead);
  const main = [...visible(frame.before), ...visible(frame.after), ...visible(frame.trail)];

  return (
    <Item asChild size="xs" className="border-0">
      <Button
        ref={setRoot}
        data-fit="row"
        variant="ghost"
        title={[
          `${ticket.key} ${ticket.title}`,
          ...(words.length > 0 ? [words.join(" · ")] : []),
          "Alt-click opens it in the right pane.",
        ].join("\n")}
        className={cn(
          "relative h-auto min-w-0 flex-1 flex-nowrap items-start justify-start gap-2 px-1.5 py-1 text-start font-normal whitespace-normal",
          className,
        )}
        {...button}
      >
        {lead.length > 0 && <ItemMedia className="pt-0.5">{draw(frame.lead)}</ItemMedia>}
        <ItemContent className={cn("min-w-0", rowGap)}>
          {frame.above.map(line)}
          <ItemTitle className="w-full min-w-0 font-normal">
            {keyShown && <span className="sr-only">{`${ticket.key} `}</span>}
            {draw(frame.before)}
            <Title item={titleItem} ticket={ticket} grow={main.length > 0} />
            {draw(frame.after)}
            {/* The trail ends the title's first line: no column beside every row (T-113). */}
            {draw(frame.trail, "ms-auto h-lh shrink-0 self-start", true)}
          </ItemTitle>
          {frame.below.map(line)}
          {/* Never seen: Item's lead column sits 2px lower, level with the title, beside a description. */}
          {frame.below.length === 0 && <ItemDescription className="hidden" />}
          {/* Other features' marks (an unsent edit, a pull request); each draws nothing when it has none. */}
          <CardMarks ticketId={ticket.id} />
        </ItemContent>
        {/* The whole ticket for screen readers: the items above are drawn for the eye. */}
        {words.length > 0 && <span className="sr-only">{`, ${words.join(", ")}`}</span>}
        {/* Every item in both forms, unseen, to measure. */}
        <span
          ref={layerRef}
          aria-hidden
          className="pointer-events-none invisible absolute top-0 left-0 size-0 overflow-hidden"
        >
          <span className="flex w-max items-center">
            {all.flatMap((p) =>
              (["full", "compact"] as const)
                .filter((form) => form === "full" || hasCompact(p))
                .map((form) => (
                  <span
                    key={`${p.key}:${form}`}
                    data-part={p.key}
                    data-measure={form}
                    className="flex"
                  >
                    <Part item={p} ticket={ticket} structure={structure} form={form} />
                  </span>
                )),
            )}
            {/* What each part another feature draws says, for the tooltip and screen readers. */}
            {all
              .filter((p) => isDrawnPart(p.part))
              .map((p) => (
                <span key={`${p.key}:words`} data-words={p.key} className="flex">
                  <DrawnPart item={p} ticketId={ticket.id} form="words" />
                </span>
              ))}
          </span>
        </span>
      </Button>
    </Item>
  );
}

/** A slot's items in the forms `fit` chose, drawn for the eye only. */
function Items(props: {
  list: ShownItem[];
  formOf: (p: ShownItem) => Form;
  ticket: Ticket;
  structure: Structure;
  className?: string;
  /** The title's row's right items, at the end of its line (`data-trail`). */
  trail?: boolean;
}) {
  if (props.list.length === 0) return null;
  return (
    <span
      aria-hidden
      data-trail={props.trail ? "" : undefined}
      className={cn("flex min-w-0 items-center gap-2", props.className)}
    >
      {props.list.map((p) => (
        <Part
          key={p.key}
          item={p}
          ticket={props.ticket}
          structure={props.structure}
          form={props.formOf(p) === "compact" ? "compact" : "full"}
        />
      ))}
    </span>
  );
}
