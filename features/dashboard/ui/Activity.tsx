// Recent activity: the last marks of the range as text, newest first, for
// reading (and reaching by keyboard) without the timeline. Folded unless the
// view is narrow, where the timeline says less.

import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  cn,
} from "@dev-hub/core/ui";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { allMarks } from "../aggregate.ts";
import type { Mark, SeriesRow } from "../contract.ts";
import { fullTime, when } from "./format.ts";
import { canOpen, openRef } from "./open.ts";

const SHOWN = 10;

const BADGE: Record<Mark["kind"], { word: string; tone: string }> = {
  pr: { word: "Merged", tone: "bg-status-success-soft text-status-success" },
  ticket: { word: "Done", tone: "bg-status-info-soft text-status-info" },
  failed: { word: "Failed", tone: "bg-status-danger-soft text-status-danger" },
  run: { word: "Ran", tone: "bg-status-neutral-soft text-status-neutral" },
};

export function Activity({
  rows,
  names,
  defaultOpen,
}: {
  rows: readonly SeriesRow[];
  names: boolean;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const marks = allMarks(rows).reverse().slice(0, SHOWN);
  const projectName = new Map(rows.map((r) => [r.id, r.name]));
  const now = Date.now();
  if (marks.length === 0) return null;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border bg-card">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" className="w-full justify-start rounded-lg px-3 font-medium">
          <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
          Recent activity
          <span className="font-normal text-muted-foreground">{marks.length}</span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="divide-y border-t">
          {marks.map((m, i) => {
            const b = m.kind === "run" && !m.ok ? BADGE.failed : BADGE[m.kind];
            const t = Date.parse(m.at);
            const body = (
              <>
                <span
                  className="w-24 shrink-0 text-xs text-muted-foreground tabular-nums"
                  title={fullTime(t)}
                >
                  {when(t, now)}
                </span>
                <Badge className={cn("shrink-0", b.tone)}>
                  {m.kind === "run" && !m.ok ? "Run failed" : b.word}
                </Badge>
                <span className="min-w-0 flex-1 truncate text-left" title={m.label}>
                  {names && (
                    <span className="text-muted-foreground">{projectName.get(m.project)} · </span>
                  )}
                  {m.label}
                </span>
                {m.ref?.kind === "pr" && (
                  <ExternalLinkIcon
                    className="shrink-0 text-muted-foreground"
                    aria-label="Opens GitHub"
                  />
                )}
              </>
            );
            return (
              <li key={`${m.at}-${i}`}>
                {canOpen(m.ref) ? (
                  <Button
                    variant="ghost"
                    className="h-auto w-full justify-start gap-2 rounded-none px-3 py-1.5 font-normal"
                    onClick={() => openRef(m.ref)}
                  >
                    {body}
                  </Button>
                ) : (
                  <div className="flex items-center gap-2 px-3 py-1.5 text-sm">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
