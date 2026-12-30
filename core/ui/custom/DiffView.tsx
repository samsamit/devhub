// A line diff of two texts (old → new) as a CodeBlock with added and removed
// lines. shadcn's CodeBlock draws diff lines but has no diffing; this adds it
// and folds long unchanged runs so an edit to a big file stays compact.

import { diffLines } from "diff";
import { memo, useMemo } from "react";
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "../components/code-block.tsx";

type Line = { variant: "default" | "added" | "removed"; text: string } | { fold: number };

const tone = {
  default: undefined,
  added: "bg-diff-added after:text-diff-added-foreground",
  removed: "bg-diff-removed after:text-diff-removed-foreground",
};

/** Unchanged lines kept around each change; longer runs fold. */
const CONTEXT = 3;

function splitLines(value: string): string[] {
  const lines = value.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function diffToLines(oldText: string, newText: string, fold = true): Line[] {
  const out: Line[] = [];
  const parts = diffLines(oldText, newText);
  parts.forEach((part, index) => {
    const lines = splitLines(part.value);
    if (part.added || part.removed) {
      const variant = part.added ? "added" : "removed";
      for (const text of lines) out.push({ variant, text });
      return;
    }
    if (!fold) {
      for (const text of lines) out.push({ variant: "default", text });
      return;
    }
    const head = index === 0 ? 0 : CONTEXT;
    const tail = index === parts.length - 1 ? 0 : CONTEXT;
    if (lines.length <= head + tail + 1) {
      for (const text of lines) out.push({ variant: "default", text });
      return;
    }
    for (const text of lines.slice(0, head)) out.push({ variant: "default", text });
    out.push({ fold: lines.length - head - tail });
    for (const text of lines.slice(lines.length - tail)) out.push({ variant: "default", text });
  });
  return out;
}

export const DiffView = memo(function DiffView({
  oldText,
  newText,
  title,
  size = "sm",
  fold = true,
  className,
}: {
  oldText: string;
  newText: string;
  /** Shown above the diff, e.g. the file path. */
  title?: string;
  size?: "default" | "sm";
  /** Fold long unchanged runs (default); false shows every line. */
  fold?: boolean;
  className?: string;
}) {
  const lines = useMemo(() => diffToLines(oldText, newText, fold), [oldText, newText, fold]);
  return (
    <CodeBlock size={size} className={className}>
      {title ? (
        <CodeBlockHeader>
          <CodeBlockTitle title={title}>{title}</CodeBlockTitle>
        </CodeBlockHeader>
      ) : null}
      {/* A box that scrolls in place, under half a short window too (T-121): never a second
          scroller of the view it sits in. */}
      <CodeBlockContent
        className="max-h-[min(20rem,40dvh)]"
        aria-label={title ? `Changes to ${title}` : "Changes"}
      >
        {lines.map((line, i) =>
          "fold" in line ? (
            <CodeBlockLine key={i} className="text-muted-foreground italic">
              {`⋯ ${line.fold} unchanged ${line.fold === 1 ? "line" : "lines"}`}
            </CodeBlockLine>
          ) : (
            <CodeBlockLine key={i} variant={line.variant} className={tone[line.variant]}>
              {line.text}
            </CodeBlockLine>
          ),
        )}
      </CodeBlockContent>
    </CodeBlock>
  );
});
