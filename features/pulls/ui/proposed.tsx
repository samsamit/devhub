// A PR's proposed actions on its page (docs/specs/pr-proposals.md 4): the cards above the
// Conversation, and the marks in Files changed on the lines a waiting one comments on.

import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@dev-hub/core/ui";
import { visible } from "@dev-hub/core/client";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PrFile } from "../detail-types.ts";
import type { Proposal, StoredComment } from "../proposal-contract.ts";
import { movedSince } from "../proposal-lines.ts";
import { GitHubText } from "./parts.tsx";
import { ProposalBody } from "./proposal.tsx";
import { reloadProposals, type Load } from "./proposals-data.ts";

/** How many decided ones the page offers; the rest are in their sessions' chats. */
const DECIDED_MAX = 10;

export const isOpen = (p: Proposal) => p.status === "waiting" || p.status === "sending";

/** A request to bring a proposal's card into view; a new object for each press. */
export type ShowProposal = { id: string };

/** The waiting proposals' cards, then the decided ones folded; nothing when there are none. */
export function ProposedActions({
  proposals,
  load,
  show,
}: {
  proposals: readonly Proposal[];
  load: Load;
  show: ShowProposal | null;
}) {
  const section = useRef<HTMLElement>(null);
  // One decided while the page shows it stays where it was, with its results.
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const fresh = proposals.filter((p) => isOpen(p) && !seen.has(p.id));
  if (fresh.length > 0) setSeen(new Set([...seen, ...fresh.map((p) => p.id)]));
  useEffect(() => {
    if (!show) return;
    const card = section.current?.querySelector<HTMLElement>(
      `[data-proposal="${CSS.escape(show.id)}"]`,
    );
    card?.scrollIntoView({ block: "start" });
    card?.focus({ preventScroll: true });
  }, [show]);
  // The cards already here stay, whatever a later read says.
  if (load.state === "error" && proposals.length === 0) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-status-danger">
        The proposed actions didn't load: {load.message}
        <Button size="xs" variant="outline" onClick={() => void reloadProposals()}>
          Retry
        </Button>
      </p>
    );
  }
  const here = proposals.filter((p) => isOpen(p) || seen.has(p.id));
  const earlier = proposals.filter((p) => !isOpen(p) && !seen.has(p.id)).slice(0, DECIDED_MAX);
  if (here.length + earlier.length === 0) return null;
  return (
    <section ref={section} aria-label="Proposed actions" className="flex min-w-0 flex-col gap-3">
      {here.length > 0 && <h4 className="text-sm font-medium">Proposed actions</h4>}
      {here
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((p) => (
          <CardFrame key={p.id} proposal={p} />
        ))}
      {earlier.length > 0 && (
        <Collapsible className="flex min-w-0 flex-col items-start gap-3">
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="xs" className="group">
              <ChevronRightIcon className="transition-transform group-aria-expanded:rotate-90" />
              Decided earlier ({earlier.length})
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="flex w-full min-w-0 flex-col gap-3">
            {earlier.map((p) => (
              <CardFrame key={p.id} proposal={p} />
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </section>
  );
}

const CardFrame = ({ proposal }: { proposal: Proposal }) => (
  <div className="min-w-0 rounded-lg border bg-card p-3">
    <ProposalBody proposal={proposal} place="page" />
  </div>
);

// ---- The marks in Files changed ------------------------------------------------

export type Mark = { key: string; proposal: string; comment: StoredComment };

/** The line comments of the waiting proposals, by the file they are on. */
export function marksOf(proposals: readonly Proposal[]): Map<string, Mark[]> {
  const map = new Map<string, Mark[]>();
  for (const p of proposals) {
    if (p.status !== "waiting") continue;
    p.actions.forEach((a, of) => {
      if (a.kind !== "review") return;
      a.comments.forEach((comment, k) => {
        const mark = { key: `${p.id}-${of}-${k}`, proposal: p.id, comment };
        map.set(comment.path, [...(map.get(comment.path) ?? []), mark]);
      });
    });
  }
  return map;
}

/** Whether the file's diff still shows the lines the mark's comment was written on. */
export const stillThere = (mark: Mark, file: PrFile) => !movedSince(mark.comment, file.patch);

/** A comment a session proposes on a line: not on GitHub, its card one press away. */
export function ProposedMark({
  mark,
  onOpen,
  file = false,
}: {
  mark: Mark;
  onOpen: (proposal: string) => void;
  /** Says the file too, where the mark isn't under its file. */
  file?: boolean;
}) {
  const { comment: c } = mark;
  const lines = c.startLine === null ? `line ${c.line}` : `lines ${c.startLine}-${c.line}`;
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md border border-dashed px-3 py-2 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge
          variant="outline"
          className="border-transparent bg-status-waiting-soft text-status-waiting"
        >
          Proposed
        </Badge>
        <span>
          On {c.side === "left" ? "old " : ""}
          {lines}
          {file && (
            <>
              {" "}
              of <code className="font-mono break-all">{visible(c.path)}</code>
            </>
          )}
          ; not on GitHub
        </span>
        <Button
          size="xs"
          variant="ghost"
          className="ml-auto"
          aria-label={`Open the proposal for ${lines}`}
          onClick={() => onOpen(mark.proposal)}
        >
          Open
        </Button>
      </div>
      <GitHubText text={c.body} />
    </div>
  );
}
