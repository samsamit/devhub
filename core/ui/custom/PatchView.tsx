// A unified patch (GitHub's `@@ -a,b +c,d @@` hunks) shown as a diff, unified or split,
// with old and new line numbers and a slot under any line for what is said about it (a
// review thread). DiffView computes a diff from two texts; a PR's files come as patches,
// with line numbers that review comments point at, so this parses rather than diffs.
// Long lines wrap: the diff never scrolls on its own, in either direction, so it sits in a
// page that scrolls in one place (docs/specs/ticket-page.md 2, 7). Text renders as text,
// coloured by its `language` once that loads (patch-highlight.ts); the numbers and the
// +/− marks stay plain.
//
// CodeExcerpt, at the end, is the other half: a whole file's text, cited lines marked,
// with a gutter and a native selection that choose whole lines (T-64). CodeExcerptBar, at the
// very end, is the Add bar under it (add the lines to a chat, copy their link, clear), shared
// by the features that show lines.

import {
  Children,
  cloneElement,
  Fragment,
  isValidElement,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useId,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  LinkIcon,
  MessageSquarePlusIcon,
  XIcon,
} from "lucide-react";
import { addToTarget, backToChat, useAddTarget } from "../../client/add-to-chat.ts";
import { useChatShown, type ResolvedTarget } from "../../client/chat-targets.ts";
import type { ContextOption } from "../../client/context.ts";
import type { PaneId, ViewRef } from "../../client/feature-ui.ts";
import { FULL_MAX } from "../../context-block.ts";
import type { LineRange } from "../../mentions.ts";
import { splitLines, visible } from "../../text.ts";
import { Button } from "../components/button.tsx";
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockLine,
} from "../components/code-block.tsx";
import { Input } from "../components/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../components/tooltip.tsx";
import { useHighlightedCode } from "../hooks/use-highlighted-code.ts";
import { cn } from "../lib/utils.ts";
import {
  DIFF_CODE_CLASS,
  usePatchColours,
  type PatchColours,
  type Token,
} from "./patch-highlight.ts";

export type PatchLine =
  | { kind: "hunk"; text: string }
  | { kind: "context"; old: number; new: number; text: string }
  | { kind: "add"; new: number; text: string }
  | { kind: "del"; old: number; text: string }
  /** `\ No newline at end of file`, after the line it is about. */
  | { kind: "note"; text: string };

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/** The patch's lines with their numbers; text before the first hunk header is skipped. */
export function parsePatch(patch: string): PatchLine[] {
  const out: PatchLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const header = HUNK.exec(line);
    if (header) {
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      inHunk = true;
      out.push({ kind: "hunk", text: line });
      continue;
    }
    if (!inHunk) continue;
    const mark = line[0];
    const text = line.slice(1);
    if (mark === "+") out.push({ kind: "add", new: newNo++, text });
    else if (mark === "-") out.push({ kind: "del", old: oldNo++, text });
    else if (mark === "\\") out.push({ kind: "note", text: line.slice(2) });
    else out.push({ kind: "context", old: oldNo++, new: newNo++, text });
  }
  return out;
}

type Side = "left" | "right";
type Cell = Extract<PatchLine, { kind: "context" | "add" | "del" }>;
export type SplitRow =
  | { kind: "hunk" | "note"; text: string }
  | { kind: "pair"; left: Cell | null; right: Cell | null };

/**
 * Split rows: context on both sides; a run of deletions beside the additions that follow
 * it, paired in order, the longer run's rest alone on its side.
 */
export function splitRows(lines: readonly PatchLine[]): SplitRow[] {
  const out: SplitRow[] = [];
  let dels: Cell[] = [];
  let adds: Cell[] = [];
  // A "no newline" note inside a run (`-}`, note, `+}`, note) waits for the run's pairs.
  let notes: SplitRow[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
      out.push({ kind: "pair", left: dels[i] ?? null, right: adds[i] ?? null });
    }
    out.push(...notes);
    dels = [];
    adds = [];
    notes = [];
  };
  for (const line of lines) {
    if (line.kind === "del") {
      if (adds.length > 0) flush();
      dels.push(line);
    } else if (line.kind === "add") adds.push(line);
    else if (line.kind === "note" && dels.length + adds.length > 0) {
      if (!notes.some((n) => n.kind === "note" && n.text === line.text)) notes.push(line);
    } else {
      flush();
      if (line.kind === "context") out.push({ kind: "pair", left: line, right: line });
      else out.push(line);
    }
  }
  flush();
  return out;
}

const TONE = {
  add: "bg-diff-added",
  del: "bg-diff-removed",
  context: "",
} as const;
const MARK = { add: "+", del: "−", context: " " } as const;

/** What goes under a line: called with the side and that side's line number. */
export type Below = (side: Side, line: number) => ReactNode;

const num = "select-none px-2 text-end tabular-nums";
/** A number's colour: muted on context, the tint's own text colour on a change (4.5:1, T-59). */
const NUM_TONE = {
  add: "text-diff-added-foreground",
  del: "text-diff-removed-foreground",
  context: "text-muted-foreground",
} as const;
const code = "min-w-0 px-2 whitespace-pre-wrap wrap-anywhere";
/** A hunk header (`@@ -a,b +c,d @@ context`), set apart from the lines in the info tone. */
const hunkRow = "bg-status-info-soft py-0.5 text-status-info";

/** The bar and tint of a marked line, as CodeExcerpt marks a cited one. */
const markedBar = "border-s-2 border-primary";

/** A line's text, after its mark: coloured when its side's tokens are known. */
function Code({ mark, text, tokens }: { mark: string; text: string; tokens?: Token[] }) {
  return (
    <>
      {`${mark} `}
      {tokens
        ? tokens.map((t, i) => (
            <span
              key={i}
              className={DIFF_CODE_CLASS}
              style={t.color ? ({ "--token": t.color } as CSSProperties) : undefined}
            >
              {visible(t.content)}
            </span>
          ))
        : visible(text)}
    </>
  );
}

/** The tokens for a line on a side: the old side's for removed lines, else the new side's. */
const tokensOf = (
  colours: PatchColours | null,
  c: Cell,
  side: Side = c.kind === "del" ? "left" : "right",
) => (side === "left" ? colours?.old.get(oldOf(c)!) : colours?.new.get(newOf(c)!));

export const PatchView = memo(function PatchView({
  patch,
  mode = "unified",
  below,
  marked,
  hunks = true,
  label,
  language,
  className,
}: {
  patch: string;
  mode?: "unified" | "split";
  /** The code's language, as languageOf gives it from the path; plain text without one. */
  language?: string | null;
  /** Content under a line (e.g. its review threads); nothing when it gives nothing. */
  below?: Below;
  /** Lines to mark with a bar and a tint (those a comment is on), by side and number. */
  marked?: (side: Side, line: number) => boolean;
  /** The `@@` lines; false leaves them out of a piece whose place is said elsewhere. */
  hunks?: boolean;
  /** The diff's accessible name, e.g. "Changes to src/a.ts". */
  label?: string;
  className?: string;
}) {
  const lines = useMemo(() => parsePatch(patch), [patch]);
  const isMarked = (c: Cell, side?: Side) => {
    if (!marked) return false;
    const [o, n] = [side === "right" ? null : oldOf(c), side === "left" ? null : newOf(c)];
    return (o !== null && marked("left", o)) || (n !== null && marked("right", n));
  };
  const rows = useMemo(() => (mode === "split" ? splitRows(lines) : null), [lines, mode]);
  const colours = usePatchColours(lines, language);
  const under = (parts: ReactNode[], span: string) => {
    const shown = parts.filter((p) => p !== null && p !== undefined && p !== false);
    return shown.length > 0 ? (
      <div className={cn(span, "border-y bg-background px-2 py-2 font-sans text-sm")}>
        <div className="flex min-w-0 flex-col gap-2">{shown}</div>
      </div>
    ) : null;
  };
  return (
    <div
      role="table"
      aria-label={label}
      className={cn(
        "grid min-w-0 font-mono text-xs leading-5",
        mode === "split"
          ? "grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]"
          : "grid-cols-[auto_auto_minmax(0,1fr)]",
        className,
      )}
    >
      {rows
        ? rows.map((row, i) => {
            if (row.kind === "hunk" && !hunks) return null;
            if (row.kind !== "pair") {
              return (
                <div
                  key={i}
                  role="row"
                  data-kind={row.kind}
                  className={cn(
                    "col-span-4 px-2",
                    row.kind === "hunk" ? hunkRow : "text-muted-foreground italic",
                  )}
                >
                  {row.text}
                </div>
              );
            }
            const { left, right } = row;
            const cell = (c: Cell | null, side: Side) => {
              const kind = c ? (c.kind === "context" ? "context" : c.kind) : null;
              const n = c ? (side === "left" ? oldOf(c) : newOf(c)) : null;
              const on = c !== null && isMarked(c, side);
              return (
                <Fragment key={side}>
                  <div
                    role="cell"
                    className={cn(
                      num,
                      kind ? [TONE[kind], NUM_TONE[kind]] : "bg-muted/40",
                      on && [markedBar, OVERLAY_CITED],
                    )}
                  >
                    {n ?? ""}
                  </div>
                  <div
                    role="cell"
                    className={cn(code, kind ? TONE[kind] : "bg-muted/40", on && OVERLAY_CITED)}
                  >
                    {on && <span className="sr-only">Marked line. </span>}
                    {c ? (
                      <Code mark={MARK[kind!]} text={c.text} tokens={tokensOf(colours, c, side)} />
                    ) : (
                      ""
                    )}
                  </div>
                </Fragment>
              );
            };
            const l = left ? oldOf(left) : null;
            const r = right ? newOf(right) : null;
            return (
              <Fragment key={i}>
                <div role="row" className="contents">
                  {cell(left, "left")}
                  {cell(right, "right")}
                </div>
                {below &&
                  under(
                    [l !== null && below("left", l), r !== null && below("right", r)],
                    "col-span-4",
                  )}
              </Fragment>
            );
          })
        : lines.map((line, i) => {
            if (line.kind === "hunk" && !hunks) return null;
            if (line.kind === "hunk" || line.kind === "note") {
              return (
                <div
                  key={i}
                  role="row"
                  data-kind={line.kind}
                  className={cn(
                    "col-span-3 px-2",
                    line.kind === "hunk" ? hunkRow : "text-muted-foreground italic",
                  )}
                >
                  {line.text}
                </div>
              );
            }
            const o = oldOf(line);
            const n = newOf(line);
            const on = isMarked(line);
            return (
              <Fragment key={i}>
                <div role="row" className="contents" data-marked={on || undefined}>
                  <div
                    role="cell"
                    className={cn(
                      num,
                      TONE[line.kind],
                      NUM_TONE[line.kind],
                      on && [markedBar, OVERLAY_CITED],
                    )}
                  >
                    {o ?? ""}
                  </div>
                  <div
                    role="cell"
                    className={cn(num, TONE[line.kind], NUM_TONE[line.kind], on && OVERLAY_CITED)}
                  >
                    {n ?? ""}
                  </div>
                  <div role="cell" className={cn(code, TONE[line.kind], on && OVERLAY_CITED)}>
                    {on && <span className="sr-only">Marked line. </span>}
                    <Code
                      mark={MARK[line.kind]}
                      text={line.text}
                      tokens={tokensOf(colours, line)}
                    />
                  </div>
                </div>
                {below &&
                  under(
                    [o !== null && below("left", o), n !== null && below("right", n)],
                    "col-span-3",
                  )}
              </Fragment>
            );
          })}
    </div>
  );
});

const oldOf = (c: Cell) => (c.kind === "add" ? null : c.old);
const newOf = (c: Cell) => (c.kind === "del" ? null : c.new);

// ---- CodeExcerpt --------------------------------------------------------------------------

/** Lines shown above and below a cited range. */
const EXCERPT_AROUND = 5;
/** Lines of context left above a range too tall to be centred. */
const CONTEXT_LINES = 3;

/** Hidden and bidirectional characters in highlighted nodes shown as marks, as the patch does. */
function visibleNode(node: ReactNode): ReactNode {
  if (typeof node === "string") return visible(node);
  if (Array.isArray(node)) return Children.map(node, visibleNode);
  if (isValidElement<{ children?: ReactNode }>(node) && node.props.children !== undefined) {
    return cloneElement(node, undefined, Children.map(node.props.children, visibleNode));
  }
  return node;
}

/** Scrolls the code block to the lines: a range that fits is centred, a taller one starts near the top. */
function scrollToLines(first: HTMLElement, last: HTMLElement) {
  const scroller = first.closest<HTMLElement>('[data-slot="code-block-content"]');
  if (!scroller) return;
  const box = scroller.getBoundingClientRect();
  const a = first.getBoundingClientRect();
  const b = last.getBoundingClientRect();
  const top = a.top - box.top + scroller.scrollTop;
  const height = b.bottom - a.top;
  const room = scroller.clientHeight;
  scroller.scrollTop =
    height <= room ? top - (room - height) / 2 : top - CONTEXT_LINES * (a.height || 0);
}

const lineEl = (node: Node | null, root: HTMLElement): HTMLElement | null => {
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  const line = el?.closest<HTMLElement>("[data-line]") ?? null;
  return line && root.contains(line) ? line : null;
};

const firstLeaf = (n: Node): Node => (n.firstChild ? firstLeaf(n.firstChild) : n);
const lastLeaf = (n: Node): Node => (n.lastChild ? lastLeaf(n.lastChild) : n);
const codeOf = (line: HTMLElement) => line.querySelector("[data-code]");

/** Whether (node, offset) is at the very start of a line's code (or in its gutter). */
function atLineStart(line: HTMLElement, node: Node, offset: number): boolean {
  if (offset !== 0) return false;
  const code = codeOf(line);
  if (!code) return false;
  return node === line || node === code || firstLeaf(code) === node || !code.contains(node);
}

/** Whether (node, offset) is at the very end of a line's code. */
function atLineEnd(line: HTMLElement, node: Node, offset: number): boolean {
  const code = codeOf(line);
  if (!code) return false;
  if (node === code || node === line) return offset >= node.childNodes.length;
  return lastLeaf(code) === node && offset >= (node.textContent?.length ?? 0);
}

/** A selection's ranges as their end points, to tell a new selection from one already read. */
const signature = (selection: Selection | null): unknown[] => {
  const out: unknown[] = [];
  for (let i = 0; selection && i < selection.rangeCount; i++) {
    const r = selection.getRangeAt(i);
    out.push(r.startContainer, r.startOffset, r.endContainer, r.endOffset);
  }
  return out;
};
const sameSignature = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The whole lines a native selection touches, reading every one of its ranges
 * (Firefox keeps several). A range that ends at the start of a later line leaves
 * that line out, and one that ends outside the code (a drag into the header or
 * the bar) runs to the first or last line shown. A selection inside a single
 * line counts only when it covers the line: picking a word is for copying it.
 * Null when nothing in `root` is chosen that way. Only reads.
 */
export function selectedLines(selection: Selection | null, root: HTMLElement): LineRange | null {
  if (!selection) return null;
  const lines = root.querySelectorAll<HTMLElement>("[data-line]");
  if (lines.length === 0) return null;
  const top = Number(lines[0]!.dataset.line);
  const bottom = Number(lines[lines.length - 1]!.dataset.line);
  let from = Infinity;
  let to = -Infinity;
  let covered = false;
  for (let i = 0; i < selection.rangeCount; i++) {
    const r = selection.getRangeAt(i);
    if (r.collapsed) continue;
    const edge = (node: Node, offset: number, end: boolean) => {
      const own = lineEl(node, root);
      if (own) return { n: Number(own.dataset.line), line: own, offset, node, side: "in" as const };
      if (node instanceof Element && root.contains(node)) {
        const child = node.childNodes[end ? offset - 1 : offset];
        const line = lineEl(child ?? null, root);
        if (line) {
          return {
            n: Number(line.dataset.line),
            line,
            offset: end ? 1 : 0,
            node: child!,
            side: "in" as const,
          };
        }
        return null;
      }
      // Outside the code: before or after it; a container around it says nothing.
      const where = root.compareDocumentPosition(node);
      if (where & Node.DOCUMENT_POSITION_CONTAINS || node === root) return null;
      if (where & Node.DOCUMENT_POSITION_CONTAINED_BY) return null;
      const before = Boolean(where & Node.DOCUMENT_POSITION_PRECEDING);
      return {
        n: before ? top : bottom,
        line: null,
        offset,
        node,
        side: before ? ("before" as const) : ("after" as const),
      };
    };
    const a = edge(r.startContainer, r.startOffset, false);
    const b = edge(r.endContainer, r.endOffset, true);
    if (!a || !b) continue;
    if (a.side !== "in" && a.side === b.side) continue;
    const first = a.n;
    let last = b.n;
    let whole = false;
    if (b.line && last > first && atLineStart(b.line, b.node, b.offset)) {
      last -= 1;
      whole = true;
    }
    if (
      a.line &&
      b.line &&
      first === last &&
      atLineStart(a.line, a.node, a.offset) &&
      atLineEnd(b.line, b.node, b.offset)
    ) {
      whole = true;
    }
    covered ||= whole || last > first;
    from = Math.min(from, first, last);
    to = Math.max(to, first, last);
  }
  return covered && Number.isFinite(from) ? { from, to } : null;
}

/** An overlay in the primary colour over a line's own background (an inset shadow draws above it). */
const OVERLAY_CITED =
  "[box-shadow:inset_0_0_0_9999px_color-mix(in_oklab,var(--primary)_7%,transparent)]";
const OVERLAY_CHOSEN =
  "[box-shadow:inset_0_0_0_9999px_color-mix(in_oklab,var(--primary)_16%,transparent)]";

/** A highlighted line on a change's tint: each token's colour mixed toward the text colour. */
function diffNode(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return Children.map(node, diffNode);
  if (!isValidElement<{ children?: ReactNode; style?: CSSProperties; className?: string }>(node)) {
    return node;
  }
  const { children, style, className } = node.props;
  const color = style?.color;
  const rest = children !== undefined ? Children.map(children, diffNode) : undefined;
  if (!color) return cloneElement(node, undefined, rest);
  const { color: _own, ...others } = style;
  return cloneElement(
    node,
    {
      className: cn(className, DIFF_CODE_CLASS),
      style: { ...others, "--token": color } as CSSProperties,
    },
    rest,
  );
}

type LineProps = {
  n: number;
  node: ReactNode;
  blank: boolean;
  digits: number;
  cited: boolean;
  /** Where the cited lines start and end, said to screen readers on those lines. */
  citeFrom: number;
  citeTo: number;
  selected: boolean;
  /** Selected and not the cited lines as they are: marked on its own. */
  apart: boolean;
  /** Added or removed by a change (a sign and a tint); undefined in text with no marks. */
  mark: "added" | "removed" | undefined;
  /** Whether any line carries a mark: every line then leaves room for the sign. */
  marking: boolean;
  onChoose: (n: number, extend: boolean) => void;
};

/** One line: it redraws only when its own marks change, not on every selection. */
const CodeLine = memo(function CodeLine({
  n,
  node,
  blank,
  digits,
  cited,
  citeFrom,
  citeTo,
  selected,
  apart,
  mark,
  marking,
  onChoose,
}: LineProps) {
  return (
    <CodeBlockLine
      // A bar in the gutter next to a light tint: the mark isn't colour alone.
      className={cn(
        "border-s-2 [&>[data-slot=code-block-line-content]]:flex [&>[data-slot=code-block-line-content]]:gap-1",
        cited ? "border-primary" : apart ? "border-primary/60" : "border-transparent",
        // A changed line keeps its tint; being cited or chosen shows as a light overlay on it.
        mark === "added" && "bg-diff-added",
        mark === "removed" && "bg-diff-removed",
        !mark && cited && "bg-primary/5",
        !mark && apart && "bg-primary/15",
        mark && cited && !apart && OVERLAY_CITED,
        mark && apart && OVERLAY_CHOSEN,
      )}
      data-line={n}
      data-mark={mark}
      data-cited={cited ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
    >
      {/* Pointer only: the keyboard and screen readers choose lines by number in the Add bar. */}
      <button
        type="button"
        data-gutter
        aria-hidden
        tabIndex={-1}
        className="cursor-pointer self-stretch px-1 text-end text-muted-foreground tabular-nums select-none hover:text-foreground"
        style={{ minWidth: `${digits + 1}ch`, boxSizing: "content-box" }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => onChoose(n, event.shiftKey)}
      >
        {n}
      </button>
      {marking && (
        <span
          aria-hidden
          className={cn(
            "w-[1ch] shrink-0 text-center select-none",
            mark === "added" && "text-diff-added-foreground",
            mark === "removed" && "text-diff-removed-foreground",
          )}
        >
          {mark === "added" ? "+" : mark === "removed" ? "−" : ""}
        </span>
      )}
      <span data-code className="min-w-0 ps-2">
        {mark && (
          <span className="sr-only select-none">{mark === "added" ? "Added: " : "Removed: "}</span>
        )}
        {cited && n === citeFrom && (
          <span className="sr-only select-none">
            {citeFrom === citeTo
              ? `Cited line ${citeFrom}: `
              : `Cited lines ${citeFrom}–${citeTo} start here: `}
          </span>
        )}
        {blank ? "\n" : mark ? diffNode(node) : node}
        {cited && n === citeTo && <span className="sr-only select-none"> End of cited lines.</span>}
      </span>
    </CodeBlockLine>
  );
});

/**
 * A file's text with the lines a link cites marked (a bar and a light tint), the
 * range with {EXCERPT_AROUND} lines around it and a Whole file toggle, a gutter
 * of line numbers and a native text selection that choose whole lines. The
 * selection is the caller's (`selection`, `onSelect`); it starts as the cited
 * range there. Colours are the highlighter's over the whole text, so an excerpt
 * reads as it does in the file. Never changes the page's own text selection.
 */
export function CodeExcerpt({
  text = "",
  sparse,
  language,
  range,
  selection,
  onSelect,
  marks,
  className,
}: {
  /** The file's text; left out when `sparse` is given. */
  text?: string;
  /** The file's extension or language name; plain text when none is known. */
  language: string;
  /** The lines a link cites. */
  range?: LineRange;
  /** The lines chosen now. */
  selection: LineRange | null;
  onSelect: (selection: LineRange | null) => void;
  /** Lines a change adds or removes, by number: a sign and a tint (T-64, a PR's lines). */
  marks?: Readonly<Record<number, "added" | "removed">>;
  /**
   * When only some of the file's lines are known: those lines, by number, ascending, in place
   * of `text`. A gap row (⋯) stands where lines are missing between two shown, or before the
   * first when it isn't the first of the excerpt.
   */
  sparse?: readonly { line: number; text: string }[];
  className?: string;
}) {
  const source = useMemo(
    () => (sparse ? sparse.map((l) => l.text).join("\n") : text),
    [sparse, text],
  );
  const colours = useHighlightedCode(source, language);
  const nodes = useMemo(() => colours.map(visibleNode), [colours]);
  const plain = useMemo(() => splitLines(source), [source]);
  // The numbers of the lines there are, ascending, and where each one's text is in `plain`.
  const lineNos = useMemo(
    () => (sparse ? sparse.map((l) => l.line) : plain.map((_, i) => i + 1)),
    [sparse, plain],
  );
  const count = lineNos.at(-1) ?? 0;
  const placeOf = useMemo(() => new Map(lineNos.map((n, i) => [n, i])), [lineNos]);
  const [whole, setWhole] = useState(false);
  const anchor = useRef<number | null>(null);
  const content = useRef<HTMLPreElement | null>(null);
  // The native selection last read, or last passed over by a gutter click: not read again.
  const seen = useRef<unknown[]>([]);
  // Only the cited lines that exist: a range past the end is shown at the end.
  const exists = range !== undefined && range.from <= count;
  const cited = exists ? { from: range.from, to: Math.min(range.to, count) } : null;
  const near = range ? { from: Math.min(range.from, count), to: Math.min(range.to, count) } : null;
  // An excerpt that would show the whole file is the file: no toggle.
  const wide =
    near !== null && near.from - EXCERPT_AROUND <= 1 && near.to + EXCERPT_AROUND >= count;
  const excerpt = near !== null && !whole && !wide;
  const first = excerpt ? Math.max(1, near.from - EXCERPT_AROUND) : 1;
  const last = excerpt ? Math.min(count, near.to + EXCERPT_AROUND) : count;
  const digits = String(count).length;
  const marking = marks !== undefined && Object.keys(marks).length > 0;
  const numbers = useMemo(
    () => lineNos.filter((n) => n >= first && n <= last),
    [lineNos, first, last],
  );

  useLayoutEffect(() => {
    const root = content.current;
    if (!root || !near) return;
    const a = root.querySelector<HTMLElement>(`[data-line="${near.from}"]`);
    const b = root.querySelector<HTMLElement>(`[data-line="${near.to}"]`);
    if (a && b) scrollToLines(a, b);
  }, [near?.from, near?.to, colours.length > 0, whole]);

  // A native selection in the code becomes the lines it touches: read when a press that began in
  // the code ends (anywhere: a drag can end outside it) and on keyup in it, if it is a new one.
  // Never written back.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  useEffect(() => {
    const root = content.current;
    if (!root) return;
    let pressed = false;
    const read = () => {
      const selection = window.getSelection();
      const now = signature(selection);
      if (sameSignature(now, seen.current)) return;
      seen.current = now;
      const lines = selectedLines(selection, root);
      if (lines) {
        anchor.current = lines.from;
        onSelectRef.current(lines);
      }
    };
    const down = (event: MouseEvent) => {
      pressed = !(event.target instanceof Element && event.target.closest("[data-gutter]"));
    };
    const up = () => {
      if (!pressed) return;
      pressed = false;
      read();
    };
    root.addEventListener("mousedown", down);
    document.addEventListener("mouseup", up);
    root.addEventListener("keyup", read);
    return () => {
      root.removeEventListener("mousedown", down);
      document.removeEventListener("mouseup", up);
      root.removeEventListener("keyup", read);
    };
  }, []);

  const latest = useRef(selection);
  latest.current = selection;
  const choose = useCallback((n: number, extend: boolean) => {
    // The page's old text selection no longer says what is chosen: it isn't read again.
    seen.current = signature(window.getSelection());
    const from = extend ? (anchor.current ?? latest.current?.from ?? n) : n;
    anchor.current = from;
    onSelectRef.current({ from: Math.min(from, n), to: Math.max(from, n) });
  }, []);

  return (
    <CodeBlock size="sm" className={cn("max-h-full min-h-0", className)}>
      {excerpt && (
        <CodeBlockHeader className="justify-between pb-1.5">
          <span className="text-xs">
            {sparse
              ? `Lines ${first}–${last}: ${numbers.length} shown`
              : `Lines ${first}–${last} of ${count}`}
          </span>
          <Button variant="ghost" size="xs" onClick={() => setWhole(true)}>
            Whole file
          </Button>
        </CodeBlockHeader>
      )}
      {range && !excerpt && !wide && (
        <CodeBlockHeader className="justify-between pb-1.5">
          <span className="text-xs">
            {sparse ? `All ${numbers.length} lines known` : `The whole file, ${count} lines`}
          </span>
          <Button variant="ghost" size="xs" onClick={() => setWhole(false)}>
            Show excerpt
          </Button>
        </CodeBlockHeader>
      )}
      <CodeBlockContent ref={content}>
        {numbers.map((n, i) => {
          const isCited = cited !== null && n >= cited.from && n <= cited.to;
          const isSelected = selection !== null && n >= selection.from && n <= selection.to;
          // The selection starts as the cited lines: it shows apart from them only once it differs.
          const apart =
            isSelected && !(selection.from === cited?.from && selection.to === cited?.to);
          const gap = sparse !== undefined && (i === 0 ? n > first : n !== numbers[i - 1]! + 1);
          return (
            <Fragment key={n}>
              {gap && (
                <span
                  data-gap
                  className="block px-1 text-muted-foreground select-none"
                  style={{ paddingInlineStart: `${digits + 1}ch` }}
                >
                  <span aria-hidden>⋯</span>
                  <span className="sr-only">Lines not in the patch are left out.</span>
                </span>
              )}
              <CodeLine
                n={n}
                node={nodes[placeOf.get(n)!]}
                blank={plain[placeOf.get(n)!] === ""}
                digits={digits}
                cited={isCited}
                citeFrom={cited?.from ?? 0}
                citeTo={cited?.to ?? 0}
                selected={isSelected}
                apart={apart}
                mark={marks?.[n]}
                marking={marking}
                onChoose={choose}
              />
            </Fragment>
          );
        })}
      </CodeBlockContent>
    </CodeBlock>
  );
}

// ---- The Add bar --------------------------------------------------------------------
// What a code excerpt's view offers for the lines chosen (docs/specs/context-picker.md 4, 7):
// add them to a chat as context, copy their link or clear them. One fixed row outside the
// view's one scroller. The chat is core's to name (the composer picking, the chat whose chip
// opened this view, the chat in the center); the bar never names one. A feature passes in what
// is its own: the item to add, the link, the project.

const NO_CHAT = "Open a chat to add these lines";

const lineNoun = (r: LineRange) => (r.from === r.to ? "line" : "lines");
const lineText = (r: LineRange) => (r.from === r.to ? String(r.from) : `${r.from}–${r.to}`);
const sameRange = (a: LineRange | null, b: LineRange | undefined) =>
  a !== null && b !== undefined && a.from === b.from && a.to === b.to;

/** "Lines 12–18", "Line 7", and "Cited lines 10–24" for the range the link cites. */
function barLabel(range: LineRange, isCited: boolean, side?: string): string {
  const word = side ? `${side} ${lineNoun(range)}` : lineNoun(range);
  const name = isCited ? `Cited ${word}` : `${word[0]!.toUpperCase()}${word.slice(1)}`;
  return `${name} ${lineText(range)}`;
}

/** The lines a selection has among the ones a file holds (sorted), or null when it has none. */
function trimToHeld(range: LineRange, held: readonly number[]): LineRange | null {
  const inside = held.filter((n) => n >= range.from && n <= range.to);
  return inside.length > 0 ? { from: inside[0]!, to: inside.at(-1)! } : null;
}

/** A button that is an icon below the bar's narrow width, with its name and a tooltip. */
function BarButton({
  label,
  icon,
  onClick,
  disabled,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className="@max-[26rem]:px-2"
        >
          {icon}
          <span className="@max-[26rem]:hidden">{label}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** From and To, the keyboard and screen-reader way to set the lines. */
function RangeFields({
  count,
  note,
  selection,
  onSelect,
}: {
  count: number;
  /** Said after the hint, when the file doesn't hold every line up to `count`. */
  note?: string;
  selection: LineRange | null;
  onSelect: (range: LineRange) => void;
}) {
  const id = useId();
  const [from, setFrom] = useState(String(selection?.from ?? ""));
  const [to, setTo] = useState(String(selection?.to ?? ""));
  useEffect(() => {
    setFrom(String(selection?.from ?? ""));
    setTo(String(selection?.to ?? ""));
  }, [selection?.from, selection?.to]);
  // A field takes its number when it is left or on Enter, not while it is typed: "30" passes
  // through 3. One field moves its own end; the other moves only to keep from before to.
  const commit = (edge: "from" | "to") => {
    const value = edge === "from" ? from : to;
    const n = Number(value);
    if (value === "" || !Number.isInteger(n) || n < 1 || n > count) {
      // Not a line of this file: back to what is chosen.
      setFrom(String(selection?.from ?? ""));
      setTo(String(selection?.to ?? ""));
      return;
    }
    const had = selection ?? { from: n, to: n };
    onSelect(
      edge === "from"
        ? { from: n, to: Math.max(n, had.to) }
        : { from: Math.min(n, had.from), to: n },
    );
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        Lines 1 to {count}.{note ? ` ${note}.` : ""} Press Enter or leave a field to choose the
        lines.
      </p>
      <div className="flex gap-3">
        {(
          [
            ["From", "from", from, setFrom],
            ["To", "to", to, setTo],
          ] as const
        ).map(([name, edge, value, set]) => (
          <div key={name} className="flex flex-1 flex-col gap-1">
            <label htmlFor={`${id}-${name}`} className="text-xs font-medium">
              {name}
            </label>
            <Input
              id={`${id}-${name}`}
              type="number"
              inputMode="numeric"
              min={1}
              max={count}
              value={value}
              className="tabular-nums"
              onChange={(event) => set(event.target.value)}
              onBlur={() => commit(edge)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commit(edge);
                }
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

export function CodeExcerptBar({
  project,
  projectName,
  nameOf,
  count,
  only,
  side,
  selection,
  cited,
  onSelect,
  item,
  link,
  view,
  pane,
}: {
  /** The project's id: a chat in another one gets the lines with their project named. */
  project: string;
  /** Its name for people. */
  projectName?: string;
  /** A project's name by its id, for the one the target chat works in (the feature knows names). */
  nameOf?: (id: string) => string | undefined;
  /** The last line the From and To fields take. */
  count: number;
  /**
   * Given when the file holds only some of its lines (an old side known from a patch): their
   * numbers, sorted, and a note for the From and To fields. Adding trims the lines chosen to
   * these, and refuses a choice that has none.
   */
  only?: { lines: readonly number[]; note: string };
  /** Names the side the lines are on when it isn't the usual one ("old": "Old lines 1–4"). */
  side?: string;
  /** The lines chosen now, already within the file. */
  selection: LineRange | null;
  /** The lines the link cites, when it does. */
  cited?: LineRange;
  onSelect: (range: LineRange | null) => void;
  /**
   * The item the lines make: the option to add and how many characters a message carries for
   * it (its text with room for the server's heading and notes), refused past one message's room.
   */
  item: (selection: LineRange) => { option: ContextOption; characters: number };
  /** The link to the lines; `inProject` when it must name the project (the chat is elsewhere). */
  link: (selection: LineRange, inProject: boolean) => string;
  /** This view, as the pane shows it: the target is found from it. */
  view: ViewRef;
  pane: PaneId;
}) {
  const target = useAddTarget(view);
  const [added, setAdded] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [away, setAway] = useState<ResolvedTarget | null>(null);
  const awayShown = useChatShown(away?.chat);
  const lastSelection = useRef(selection);
  const first = useRef(true);

  // A change of the lines is said once, not the view's first draw.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (
      lastSelection.current?.from === selection?.from &&
      lastSelection.current?.to === selection?.to
    )
      return;
    lastSelection.current = selection;
    setProblem(null);
    setAdded(null);
    setSaid(
      selection
        ? `${selection.from === selection.to ? "Line" : "Lines"} ${lineText(selection)} selected`
        : "No lines selected",
    );
  }, [selection]);

  const label = selection ? barLabel(selection, sameRange(selection, cited), side) : "Select lines";

  const quoted = target ? `"${target.label}"` : "";

  // The project's name goes in the link unless the chat it is for is already in it.
  const copy = () => {
    if (!selection) return;
    const text = link(selection, !target || target.project !== project);
    const done = navigator.clipboard?.writeText(text);
    const ok = () => setSaid(`Copied the link to ${lineNoun(selection)} ${lineText(selection)}`);
    const fail = () => setProblem("Couldn't copy the link");
    if (!done) fail();
    else done.then(ok, fail);
  };

  const add = () => {
    if (!selection || !target) return;
    const chosen = only ? trimToHeld(selection, only.lines) : selection;
    if (!chosen) {
      setProblem(
        `The file holds none of ${lineNoun(selection)} ${lineText(selection)}. Choose lines it holds.`,
      );
      return;
    }
    const { option, characters } = item(chosen);
    if (characters > FULL_MAX) {
      setProblem(
        `Those ${lineNoun(chosen)} come to ${characters.toLocaleString()} characters; one message carries ${FULL_MAX.toLocaleString()}. Choose fewer lines.`,
      );
      return;
    }
    const result = addToTarget(target, option);
    setAway(null);
    if (result === "full") {
      setProblem("This message already has 10 items");
    } else if (result === "has") {
      setProblem(`${target.label} already has ${lineNoun(chosen)} ${lineText(chosen)}`);
    } else {
      setProblem(null);
      setSaid(`Added ${lineNoun(chosen)} ${lineText(chosen)} to ${target.label}`);
      // Seen as well as announced: the chat may be out of sight (under this pane, or replaced).
      setAdded(`Added to ${target.label}`);
      if (!target.mounted) setAway(target);
    }
  };

  const differs = target?.project !== undefined && target.project !== project;

  return (
    <TooltipProvider>
      <div
        role="group"
        aria-label="Add lines to a chat"
        className="@container flex shrink-0 flex-col gap-1.5"
      >
        <div className="flex flex-nowrap items-center gap-2">
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 tabular-nums"
                aria-label={`${label}. Choose the lines by number`}
              >
                {label}
                <ChevronDownIcon />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-64">
              <RangeFields
                count={count}
                note={only?.note}
                selection={selection}
                onSelect={onSelect}
              />
            </PopoverContent>
          </Popover>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="sm" className="min-w-0" disabled={!selection || !target} onClick={add}>
                <MessageSquarePlusIcon />
                <span className="min-w-0 truncate">
                  {target ? `Add to ${quoted}` : "Add to chat"}
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>{target ? `Add to ${quoted}` : NO_CHAT}</TooltipContent>
          </Tooltip>
          <BarButton label="Copy link" icon={<LinkIcon />} disabled={!selection} onClick={copy} />
          <BarButton
            label="Clear"
            icon={<XIcon />}
            disabled={!selection}
            onClick={() => onSelect(null)}
          />
          {added && <span className="min-w-0 truncate text-xs text-muted-foreground">{added}</span>}
          {away && !awayShown && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                if (backToChat(away, pane)) setAway(null);
              }}
            >
              <ArrowLeftIcon />
              Back to chat
            </Button>
          )}
        </div>
        {!target && <p className="text-xs text-muted-foreground">{NO_CHAT}</p>}
        {differs && (
          <p className="text-xs text-muted-foreground">
            These lines are from {projectName ?? "another project"}; {target.label} works in{" "}
            {(target.project && nameOf?.(target.project)) ?? "another project"}. They go with their
            project named.
          </p>
        )}
        {problem && (
          <p role="alert" className="text-xs text-destructive">
            {problem}
          </p>
        )}
        <span role="status" aria-live="polite" className="sr-only">
          {said}
        </span>
      </div>
    </TooltipProvider>
  );
}
