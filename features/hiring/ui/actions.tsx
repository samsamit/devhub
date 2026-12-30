// The person's two answers to a candidate, shared by the Hirings page and the
// chat card: Decline (with an optional reason for the proposer) and the
// card's Hire confirmation (what is granted, where it goes). Both call the
// person's verbs; nothing here runs for an agent.

import { errorText } from "@dev-hub/core/client";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldLabel,
  Spinner,
  Textarea,
} from "@dev-hub/core/ui";
import { useEffect, useState } from "react";
import type { Candidate } from "../contract.ts";
import {
  declineCandidate,
  DESTINATIONS,
  getCandidate,
  hireCandidate,
  type Current,
} from "./data.ts";

export const STATUS: Record<Candidate["status"], { label: string; tone: string; soft: string }> = {
  waiting: {
    label: "Waiting for you",
    tone: "text-status-waiting",
    soft: "bg-status-waiting-soft",
  },
  hired: { label: "Hired", tone: "text-status-success", soft: "bg-status-success-soft" },
  declined: { label: "Declined", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
};

export const destinationLabel = (to: Candidate["to"]) =>
  DESTINATIONS.find((d) => d.value === to)!.label;

/** What a card hears of a decision made in its dialog (Needs you's deck: which way it leaves). */
type Decides = { onAnswering?: () => void; onFailed?: (message: string) => void };

export function DeclineDialog(
  props: { candidate: Candidate; open: boolean; onClose: () => void } & Decides,
) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = () => {
    setBusy(true);
    setError(undefined);
    props.onAnswering?.();
    declineCandidate(props.candidate, reason).then(
      () => {
        setBusy(false);
        setReason("");
        props.onClose();
      },
      (e: unknown) => {
        setBusy(false);
        setError(errorText(e));
        props.onFailed?.(errorText(e));
      },
    );
  };
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Decline {props.candidate.name}?</DialogTitle>
          <DialogDescription>
            Nothing is written. The candidate stays in Hirings as declined.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="hiring-decline-reason">Reason (optional)</FieldLabel>
          <Textarea
            id="hiring-decline-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={2000}
            rows={3}
          />
          <FieldDescription>Sent to the session that proposed it.</FieldDescription>
        </Field>
        {error && <p className="text-sm text-status-danger">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={run} disabled={busy}>
            {busy && <Spinner />}
            Decline
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The chat card's Hire: the candidate as the card showed it, to its suggested
 * destination, with what it is granted said first. A change to an agent
 * already hired needs its diff, so that one goes to Review instead. Mount it
 * only while open: the revision it hires is the one shown when it opened.
 */
export function HireDialog(
  props: {
    candidate: Candidate;
    /** The newest revision; the card's own when left out. */
    latest?: number;
    open: boolean;
    onClose: () => void;
    onReview: () => void;
  } & Decides,
) {
  const { candidate } = props;
  const [seen] = useState(candidate.revision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [current, setCurrent] = useState<Current | undefined>();
  const { projectId, id, to } = candidate;
  useEffect(() => {
    let live = true;
    getCandidate({ projectId, id }, to).then(
      (got) => live && setCurrent(got.current),
      (e: unknown) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId, id, to]);
  const run = () => {
    setBusy(true);
    setError(undefined);
    props.onAnswering?.();
    hireCandidate({ ...candidate, revision: seen }, { to: candidate.to }).then(
      () => {
        setBusy(false);
        props.onClose();
      },
      (e: unknown) => {
        setBusy(false);
        setError(errorText(e));
        props.onFailed?.(errorText(e));
      },
    );
  };
  const changed = (props.latest ?? candidate.revision) !== seen;
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Hire {candidate.name}?</DialogTitle>
          <DialogDescription>
            It goes to {destinationLabel(candidate.to)}:{" "}
            {DESTINATIONS.find((d) => d.value === candidate.to)!.detail}
          </DialogDescription>
        </DialogHeader>
        {/* Why Hire is off, first: a long asks list may push the rest below the fold. */}
        {current && (
          <p className="text-sm text-status-warning">
            {candidate.hiresAs} is hired already: this changes it. Review the change first.
          </p>
        )}
        {changed && (
          <p className="text-sm text-status-danger">
            The proposer revised it since this opened; review it again.
          </p>
        )}
        {candidate.asks.length > 0 ? (
          <div className="flex flex-col gap-1 text-sm">
            <p className="font-medium text-status-warning">You grant what it asks for:</p>
            {/* Each grant whole, wrapped at any point: a long tools list or server command too. */}
            <ul className="list-outside list-disc ps-4 text-muted-foreground">
              {candidate.asks.map((a) => (
                <li key={a.field} className="wrap-anywhere">
                  <span className="font-mono text-foreground">{a.field}</span>: {a.value}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">To drop any of them, use Review.</p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            It asks for nothing beyond a name, a description, a model and an effort.
          </p>
        )}
        {error && <p className="text-sm text-status-danger">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={props.onReview}>
            Review
          </Button>
          <Button onClick={run} disabled={busy || current === undefined || !!current || changed}>
            {busy && <Spinner />}
            Hire
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
