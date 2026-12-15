// The hiring card in a chat (FeatureUi.toolViews), under a call of
// hiring.propose or hiring.update: the candidate as that call left it (its
// revision; for an update, the note, the widened fields and the diff), its
// live status, what it asks for, why, and where it would go, with Hire, Review,
// Chat with recruiter and Decline while it waits. Hire takes the revision the
// card shows: once a newer one exists, it hires from the newer card or Review.

import { errorText, openView, type ToolViewProps } from "@dev-hub/core/client";
import { Badge, Button, DiffView, cn } from "@dev-hub/core/ui";
import { UserPlusIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Candidate } from "../contract.ts";
import { DeclineDialog, destinationLabel, HireDialog, STATUS } from "./actions.tsx";
import { getChanges, useCandidate, useHiringLoad, type Changes, type Widened } from "./data.ts";
import { ChatButton } from "./RecruiterChat.tsx";

/** The candidate a call answered with, or null while it runs or when it failed. */
export function candidateOf(props: ToolViewProps): Candidate | null {
  if (props.status !== "done" || !props.result) return null;
  try {
    const out = JSON.parse(props.result) as { candidate?: Candidate };
    return out.candidate?.id ? out.candidate : null;
  } catch {
    return null;
  }
}

export function CandidateCard(props: ToolViewProps) {
  const answered = candidateOf(props);
  if (!answered) return null;
  const note = typeof props.input.note === "string" ? props.input.note : null;
  return <Card answered={answered} note={note} />;
}

export const reviewCandidate = (id: string) =>
  openView({ kind: "hiring", params: { id } }, "right");

function Card({ answered, note }: { answered: Candidate; note: string | null }) {
  useHiringLoad();
  const live = useCandidate(answered.id) ?? answered;
  // The card shows its call's revision; the decision, and a newer revision, are the live one's.
  const shown: Candidate =
    live.revision === answered.revision
      ? live
      : {
          ...answered,
          status: live.status,
          hiredAs: live.hiredAs,
          declineReason: live.declineReason,
          decidedAt: live.decidedAt,
        };
  return (
    <div className="mt-1 ml-6 flex max-w-xl flex-col gap-2 rounded-md border border-border p-3 text-sm">
      <CandidateBody
        candidate={shown}
        latest={live.revision}
        onReview={() => reviewCandidate(shown.id)}
      >
        {answered.revision > 1 && <RevisionChanges candidate={answered} note={note} />}
      </CandidateBody>
    </div>
  );
}

/** What an update changed: its note, the widening fields it touched (marked), and the diff. */
export function RevisionChanges({
  candidate,
  note,
}: {
  candidate: Candidate;
  note: string | null;
}) {
  const [changes, setChanges] = useState<Changes>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);
  const { projectId, id, revision } = candidate;
  useEffect(() => {
    let live = true;
    getChanges({ projectId, id }, { since: revision - 1, to: revision }).then(
      (c) => live && setChanges(c),
      (e: unknown) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId, id, revision]);
  return (
    <div className="flex flex-col gap-1.5" aria-label={`Revision ${revision}`}>
      <p className="text-xs">
        <span className="font-medium">Revision {revision}</span>
        {note ? <span className="text-muted-foreground">: {note}</span> : null}
      </p>
      {error && <p className="text-xs text-status-danger">{error}</p>}
      {changes && <WidenedList widened={changes.widened} />}
      {changes?.since && (
        <>
          <Button
            variant="link"
            size="xs"
            className="self-start px-0"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "Hide the diff" : `Show the diff from revision ${changes.since.revision}`}
          </Button>
          {open && (
            <DiffView
              oldText={changes.since.content}
              newText={changes.now.content}
              title={`Revision ${changes.since.revision} → ${changes.now.revision}`}
              size="sm"
            />
          )}
        </>
      )}
    </div>
  );
}

/** Widening fields that changed, each marked: only the person grants them. */
export function WidenedList({ widened }: { widened: readonly Widened[] }) {
  if (widened.length === 0) {
    return <p className="text-xs text-muted-foreground">No widening field changed.</p>;
  }
  return (
    <ul className="flex flex-col gap-1 text-xs" aria-label="Widening fields that changed">
      {widened.map((w) => (
        <li key={w.field} className="min-w-0 rounded-sm bg-status-warning-soft px-2 py-1">
          <span className="font-mono text-status-warning">{w.field}</span>
          <span className="text-muted-foreground">
            {": "}
            {w.before === null ? "added" : w.after === null ? "removed" : "changed"}
          </span>
          <span className="block truncate font-mono" title={`${w.before} → ${w.after}`}>
            {w.before ?? "(none)"} → {w.after ?? "(none)"}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * A candidate's summary and, while it waits, Hire, Review, Chat with recruiter
 * and Decline: the chat's card and Needs you's (T-37). `latest` is the newest
 * revision: when the card shows an older one, Hire is off. `onAnswering` and
 * `onFailed` hear a hire or decline the person confirmed in its dialog.
 */
export function CandidateBody({
  candidate,
  latest = candidate.revision,
  onReview,
  onAnswering,
  onFailed,
  decided = false,
  children,
}: {
  candidate: Candidate;
  latest?: number;
  onReview: () => void;
  /** Decided elsewhere (Needs you's `gone`): Hire and Decline show, out of use; Review stays. */
  decided?: boolean;
  onAnswering?: (motion: "left" | "right") => void;
  onFailed?: (message: string) => void;
  /** Shown above the buttons (an update's changes). */
  children?: ReactNode;
}) {
  const [hiring, setHiring] = useState(false);
  const [declining, setDeclining] = useState(false);
  const status = STATUS[candidate.status];
  const waiting = candidate.status === "waiting";
  const stale = latest !== candidate.revision;
  const facts = [
    candidate.revision > 1 && `revision ${candidate.revision}`,
    candidate.model && `model ${candidate.model}`,
    candidate.effort && `effort ${candidate.effort}`,
    `to ${destinationLabel(candidate.to)}`,
  ].filter(Boolean);
  const review = () => {
    setHiring(false);
    onReview();
  };
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <UserPlusIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium" title={candidate.name}>
          Candidate: {candidate.name}
        </span>
        <Badge variant="outline" className={cn("border-transparent", status.tone, status.soft)}>
          {status.label}
        </Badge>
      </div>
      {candidate.description && <p className="line-clamp-2">{candidate.description}</p>}
      <p className="text-xs text-muted-foreground">{facts.join(" · ")}</p>
      {candidate.asks.length > 0 && (
        <p className="text-xs text-status-warning">
          Asks for: {candidate.asks.map((a) => a.field).join(", ")}
        </p>
      )}
      <p className="line-clamp-2 text-xs text-muted-foreground" title={candidate.reason}>
        Why: {candidate.reason}
      </p>
      {children}
      {candidate.status === "hired" && candidate.hiredAs && (
        <p className="text-xs text-muted-foreground">Hired as {candidate.hiredAs}.</p>
      )}
      {candidate.status === "declined" && candidate.declineReason && (
        <p className="text-xs text-muted-foreground">Declined: {candidate.declineReason}</p>
      )}
      {waiting && stale && (
        <p className="text-xs text-status-info">
          Revision {latest} is the newest: hire it from its card or Review.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {waiting && (
          <Button size="xs" disabled={decided || stale} onClick={() => setHiring(true)}>
            Hire{candidate.revision > 1 ? ` revision ${candidate.revision}` : ""}
          </Button>
        )}
        <Button size="xs" variant="outline" onClick={review}>
          Review
        </Button>
        {waiting && (
          <ChatButton size="xs" variant="outline" disabled={decided} candidate={candidate} />
        )}
        {waiting && (
          <Button size="xs" variant="ghost" disabled={decided} onClick={() => setDeclining(true)}>
            Decline
          </Button>
        )}
      </div>
      {hiring && (
        <HireDialog
          candidate={candidate}
          latest={latest}
          open
          onClose={() => setHiring(false)}
          onReview={review}
          onAnswering={() => onAnswering?.("right")}
          onFailed={onFailed}
        />
      )}
      <DeclineDialog
        candidate={candidate}
        open={declining}
        onClose={() => setDeclining(false)}
        onAnswering={() => onAnswering?.("left")}
        onFailed={onFailed}
      />
    </>
  );
}
