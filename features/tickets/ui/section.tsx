// The ticket page's sections (docs/specs/ticket-page.md 2). A field's type says how it
// reads (T-88): long content (markdown, the comment thread, Sessions) has its header above
// it and takes the column's whole width; a short value (text, choice, link) is a row, its
// label beside it where the column has 36rem, above it where it doesn't. Never by the
// value itself, so nothing moves as one is added or edited.

import type { Tone } from "@dev-hub/core/client";
import { cn } from "@dev-hub/core/ui";
import type { ReactNode } from "react";
import type { FieldDef } from "../structure.ts";
import { TONE_CLASS } from "./card.tsx";

/**
 * The column sections stand in, 40px apart; rows in a row stand closer. The
 * gap is a margin on the row, not a box around a run of them: a field shown or
 * hidden between two would remount them and lose an open draft. Inside `@container`.
 */
export const SECTIONS =
  "flex flex-col gap-10 [&>[data-row]+[data-row]]:-mt-6 @xl:[&>[data-row]+[data-row]]:-mt-8";

/** Whether a field's content goes under its header, at the column's width. */
const isLong = (type: FieldDef["type"]) => type === "markdown" || type === "comments";

/** A section's title in its document tone, if it has one. */
export function Toned({ tone, children }: { tone?: Tone; children: ReactNode }) {
  return tone ? <span className={TONE_CLASS[tone]}>{children}</span> : children;
}

export function SectionHeader(props: { id?: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-7 flex-wrap items-center gap-2">
      <h3 id={props.id} className="min-w-0 flex-auto text-sm font-medium wrap-break-word">
        {props.title}
      </h3>
      {props.children}
    </div>
  );
}

/** A field: its label (with its notes and Edit, `actions`) and its content, by its type. */
export function FieldFrame(props: {
  id: string;
  type: FieldDef["type"];
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const long = isLong(props.type);
  return (
    <section
      aria-labelledby={props.id}
      data-row={long ? undefined : ""}
      className={cn("flex flex-col", long ? "gap-3" : "gap-x-6 gap-y-1 @xl:flex-row")}
    >
      {long ? (
        <SectionHeader id={props.id} title={props.title}>
          {props.actions}
        </SectionHeader>
      ) : (
        <div className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-2 @xl:w-56 @xl:self-start">
          <h3
            id={props.id}
            className="min-w-0 flex-auto text-sm font-medium wrap-break-word text-muted-foreground"
          >
            {props.title}
          </h3>
          {props.actions}
        </div>
      )}
      <div className={cn("flex min-w-0 flex-col gap-3", !long && "flex-1")}>{props.children}</div>
    </section>
  );
}
