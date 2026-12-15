// The setting proposal card's body (docs/specs/setting-proposals.md 4), one for
// the chat's tool view, Needs you and the project's settings part: who
// proposed it and why, per call what changes (commands and paths verbatim,
// widening fields marked), and Approve, Edit and Decline while it waits.
// Agent text is data: React renders it as text, never as HTML or markdown.

import { errorText, useProposalEditor, useProposalEditors } from "@dev-hub/core/client";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DiffView,
  Field,
  FieldLabel,
  Spinner,
  Textarea,
  cn,
} from "@dev-hub/core/ui";
import { SlidersHorizontalIcon, TerminalIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import type { Call, Field as ShownField, Proposal, Shown, Status } from "../contract.ts";
import { approveProposal, declineProposal, useProjectName } from "./data.ts";

export const STATUS: Record<Status, { label: string; tone: string; soft: string }> = {
  waiting: {
    label: "Waiting for you",
    tone: "text-status-waiting",
    soft: "bg-status-waiting-soft",
  },
  approved: { label: "Approved", tone: "text-status-success", soft: "bg-status-success-soft" },
  declined: { label: "Declined", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
  withdrawn: { label: "Withdrawn", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
  expired: { label: "Expired", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
  superseded: { label: "Replaced", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
  obsolete: { label: "Already set", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
};

/** Who proposed it, as dev-hub says it: a session only by its title, quoted. */
export function proposerOf(p: Proposal): string {
  if (p.proposedBy === "user") return "you";
  if (!p.proposerSession) return "an agent outside dev-hub's sessions";
  return p.proposerTitle ? `the session “${p.proposerTitle}”` : "a session";
}

/** "in 6 days", "in 3 hours", "within the hour". */
export function expiresIn(iso: string, now: number): string {
  const ms = Date.parse(iso) - now;
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 48) return `in ${Math.floor(hours / 24)} days`;
  if (hours >= 1) return `in ${hours} hour${hours === 1 ? "" : "s"}`;
  return "within the hour";
}

export function ProposalBody({
  proposal: p,
  decided = false,
  showProject = true,
  onAnswering,
  onFailed,
}: {
  proposal: Proposal;
  /** Off where the page already names the project (Project settings). */
  showProject?: boolean;
  /** Decided elsewhere while the card stays (Needs you): its decisions are out of use. */
  decided?: boolean;
  onAnswering?: (motion: "left" | "right") => void;
  onFailed?: (message: string) => void;
}) {
  const project = useProjectName(p.projectId);
  const editors = useProposalEditors();
  const hasEditor = (verb: string) => editors.has(verb);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [declining, setDeclining] = useState(false);
  const status = STATUS[p.status];
  const waiting = p.status === "waiting";
  const open = waiting && !decided;
  const staleId = `stale-${p.id}`;
  const approve = () => {
    setBusy(true);
    setError(undefined);
    onAnswering?.("right");
    approveProposal(p).then(
      () => setBusy(false),
      (e: unknown) => {
        setBusy(false);
        setError(errorText(e));
        onFailed?.(errorText(e));
      },
    );
  };
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm" data-proposal={p.id}>
      <div className="flex flex-wrap items-center gap-2">
        <SlidersHorizontalIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <h3 className="font-medium">Setting proposal</h3>
        {showProject && project && <span className="text-muted-foreground">· {project}</span>}
        <Badge
          variant="outline"
          className={cn("ml-auto border-transparent", status.tone, status.soft)}
        >
          {status.label}
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground">
        From {proposerOf(p)}
        {p.revision > 1 && <> · revision {p.revision}</>}
        {p.status === "waiting" && <> · expires {expiresIn(p.expiresAt, Date.now())}</>}
      </p>
      <blockquote className="border-l-2 border-border pl-3 whitespace-pre-wrap break-words">
        {p.reason}
      </blockquote>
      {p.stale && waiting && (
        <p
          id={staleId}
          className="flex gap-2 rounded-md bg-status-warning-soft px-3 py-2 text-status-warning"
        >
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            Can't be approved as it stands: {p.stale}. Its agent can revise it; you can also decline
            it.
          </span>
        </p>
      )}
      {p.shown.map((shown, i) => (
        <CallChanges
          boxed={p.shown.length > 1}
          key={i}
          shown={shown}
          call={p.calls[i]!}
          result={p.results?.[i]}
          editable={open}
        />
      ))}
      {p.status === "declined" && (
        <p className="text-muted-foreground">
          You declined it{p.declineReason ? ":" : "."}{" "}
          {p.declineReason && (
            <span className="whitespace-pre-wrap text-foreground">{p.declineReason}</span>
          )}
        </p>
      )}
      {p.status === "obsolete" && (
        <p className="text-muted-foreground">
          Every value was already as proposed; nothing changed.
        </p>
      )}
      {error && (
        <p role="alert" className="text-status-danger">
          {error}
        </p>
      )}
      {waiting && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!open || busy || Boolean(p.stale)}
            aria-describedby={p.stale ? staleId : undefined}
            onClick={approve}
          >
            {busy && <Spinner />}
            Approve
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!open || busy}
            onClick={() => setDeclining(true)}
          >
            Decline
          </Button>
        </div>
      )}
      {open && p.calls.some((c) => hasEditor(c.verb)) && (
        <p className="text-xs text-muted-foreground">
          Edit opens the setting's own editor with these values; saving there is your own change,
          and this proposal still waits.
        </p>
      )}
      <DeclineDialog
        proposal={p}
        open={declining}
        onClose={() => setDeclining(false)}
        onAnswering={() => onAnswering?.("left")}
        onFailed={onFailed}
      />
    </div>
  );
}

const RESULT: Record<"applied" | "failed" | "skipped", { label: string; tone: string }> = {
  applied: { label: "Applied", tone: "text-status-success" },
  failed: { label: "Failed", tone: "text-status-danger" },
  skipped: { label: "Not run", tone: "text-status-neutral" },
};

function CallChanges({
  boxed,
  shown,
  call,
  result,
  editable,
}: {
  boxed: boolean;
  shown: Shown;
  call: Call;
  result?: Proposal["results"] extends (infer R)[] | null ? R : never;
  editable: boolean;
}) {
  const edit = useProposalEditor(call.verb);
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col gap-2",
        boxed ? "rounded-md border border-border p-3" : "border-t border-border pt-3",
      )}
      aria-label={shown.title}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="min-w-0 flex-1 font-medium break-words">{shown.title}</h4>
        {result && (
          <span className={cn("text-xs font-medium", RESULT[result.status].tone)}>
            {RESULT[result.status].label}
          </span>
        )}
        {editable && edit && (
          <Button size="xs" variant="outline" onClick={() => edit(call.input)}>
            Edit…
          </Button>
        )}
      </div>
      {result?.error && <p className="text-xs text-status-danger break-words">{result.error}</p>}
      <dl className="flex flex-col gap-2">
        {shown.fields.map((f, i) => (
          <FieldChange key={i} field={f} />
        ))}
      </dl>
    </section>
  );
}

/** One field: its label and marks, then now and proposed (a diff for text over several lines). */
export function FieldChange({ field: f }: { field: ShownField }) {
  const same = f.current === f.proposed;
  const verbatim = f.kind !== "text";
  const multiline = (f.current ?? "").includes("\n") || (f.proposed ?? "").includes("\n");
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="font-medium">{f.label}</span>
        {same && <span className="text-muted-foreground">unchanged</span>}
        {f.kind === "command" && !same && (
          <Badge
            variant="outline"
            className="border-transparent bg-status-neutral-soft text-status-neutral"
          >
            <TerminalIcon aria-hidden />
            Runs on your machine
          </Badge>
        )}
        {f.widens && !same && (
          <Badge
            variant="outline"
            className="border-transparent bg-status-warning-soft text-status-warning"
          >
            <TriangleAlertIcon aria-hidden />
            Widens what agents may do
          </Badge>
        )}
      </dt>
      <dd className="min-w-0">
        {multiline && !same ? (
          <DiffView
            oldText={visible(f.current ?? "")}
            newText={visible(f.proposed ?? "")}
            size="sm"
            fold={false}
          />
        ) : (
          <div className="flex flex-col gap-0.5 text-xs">
            {!same && (
              <div className="flex min-w-0 gap-2">
                <span className="w-16 shrink-0 text-muted-foreground">Now</span>
                <Value text={f.current} verbatim={verbatim} empty="not set" />
              </div>
            )}
            <div className="flex min-w-0 gap-2">
              <span className="w-16 shrink-0 text-muted-foreground">
                {same ? "Stays" : "Proposed"}
              </span>
              <Value
                text={f.proposed}
                verbatim={verbatim}
                empty={same ? "not set" : "cleared"}
                strong={!same}
                muted={same}
              />
            </div>
          </div>
        )}
        {f.note && <p className="mt-1 text-xs text-muted-foreground">{f.note}</p>}
      </dd>
    </div>
  );
}

/**
 * Text with what can't be seen made visible: control and format characters
 * (a bidi override, a zero-width space, an escape) as \u{…}, so a value can't
 * read as something else on the card. Line breaks and tabs stay.
 */
export const visible = (text: string): string =>
  text.replace(
    /(?![\n\t])[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`,
  );

/** A value as it is: a command or path verbatim in monospace, wrapped, never cut. */
function Value({
  text,
  verbatim,
  empty,
  strong = false,
  muted = false,
}: {
  text: string | null;
  verbatim: boolean;
  empty: string;
  strong?: boolean;
  /** An unchanged value: quieter, by token (never by opacity, which fails contrast). */
  muted?: boolean;
}) {
  if (text === null) return <span className="text-muted-foreground italic">{empty}</span>;
  return verbatim ? (
    <code
      className={cn(
        "min-w-0 rounded-sm bg-muted px-1 py-0.5 font-mono wrap-anywhere whitespace-pre-wrap",
        strong && "font-medium",
        muted && "text-muted-foreground",
      )}
    >
      {visible(text)}
    </code>
  ) : (
    <span
      className={cn(
        "min-w-0 break-words whitespace-pre-wrap",
        strong && "font-medium",
        muted && "text-muted-foreground",
      )}
    >
      {visible(text)}
    </span>
  );
}

function DeclineDialog(props: {
  proposal: Proposal;
  open: boolean;
  onClose: () => void;
  onAnswering?: () => void;
  onFailed?: (message: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = () => {
    setBusy(true);
    setError(undefined);
    props.onAnswering?.();
    declineProposal(props.proposal, reason).then(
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
    <Dialog open={props.open} onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Decline this setting proposal?</DialogTitle>
          <DialogDescription>
            Nothing changes.
            {props.proposal.proposedBy === "user"
              ? ""
              : ` Your reason is sent to ${proposerOf(props.proposal)}.`}
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor={`decline-${props.proposal.id}`}>Reason (optional)</FieldLabel>
          <Textarea
            id={`decline-${props.proposal.id}`}
            value={reason}
            maxLength={2000}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-status-danger">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={run} disabled={busy}>
            {busy && <Spinner />}
            Decline
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
