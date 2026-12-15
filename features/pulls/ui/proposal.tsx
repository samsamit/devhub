// A proposal's card (docs/specs/pr-proposals.md 4): what a session proposes to write on a PR,
// each action as GitHub will show it, what the preview can't show said above it, and the
// person's edits: drop an action or a line comment, change a text or a review's event. Approve
// sends the revision, hash and PR head the card shows, with those edits; Decline takes a
// reason for the session. Once decided it shows what went. One card for the chat's tool view,
// Needs you and the PR page; text from the agent and GitHub goes through visible().

import {
  errorText,
  Mention,
  openView,
  visible,
  type ToolViewProps,
  type ViewRef,
} from "@dev-hub/core/client";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Label,
  languageOf,
  NativeSelect,
  NativeSelectOption,
  PatchView,
  Spinner,
  Textarea,
  cn,
} from "@dev-hub/core/ui";
import { ArrowUpRightIcon, GitPullRequestIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import {
  Component,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { PrFiles, ReviewThread } from "../detail-types.ts";
import type {
  Action,
  DiffLine,
  Proposal,
  ProposalStatus,
  Result,
  ReviewEvent,
  StoredComment,
} from "../proposal-contract.ts";
import { movedSince } from "../proposal-lines.ts";
import { escapeHidden, textFlags, type TextFlag } from "../text-flags.ts";
import { usePullsLoad } from "./data.ts";
import { usePrDetail, usePrFiles } from "./detail-data.ts";
import { withMedia } from "./media-text.ts";
import { GitHubText } from "./parts.tsx";
import {
  approvedOf,
  draftOf,
  draftProblem,
  changeDesk,
  clearDesk,
  desks,
  sendsWords,
  sentDraft,
  setAction,
  setComment,
  type Draft,
} from "./proposal-draft.ts";
import {
  approveProposal,
  declineProposal,
  reloadProposals,
  useProposal,
  useProposalsLoad,
  type Load,
} from "./proposals-data.ts";

export const STATUS: Record<ProposalStatus, { label: string; tone: string; soft: string }> = {
  waiting: {
    label: "Waiting for you",
    tone: "text-status-waiting",
    soft: "bg-status-waiting-soft",
  },
  sending: { label: "Sending", tone: "text-status-info", soft: "bg-status-info-soft" },
  approved: { label: "Approved", tone: "text-status-success", soft: "bg-status-success-soft" },
  declined: { label: "Declined", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
  withdrawn: { label: "Withdrawn", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
  expired: { label: "Expired", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
};

const RESULT: Record<Result["status"], { label: string; tone: string }> = {
  sent: { label: "Sent", tone: "text-status-success" },
  failed: { label: "Failed", tone: "text-status-danger" },
  unknown: { label: "May not have gone", tone: "text-status-warning" },
  skipped: { label: "Not sent", tone: "text-status-neutral" },
};

const EVENTS: Record<ReviewEvent, string> = {
  comment: "Comment",
  approve: "Approve",
  requestChanges: "Request changes",
};

/** What needs care, and what only happens on GitHub as usual, said apart. */
const CARE: Partial<Record<TextFlag["kind"], string>> = {
  html: "Raw HTML: GitHub renders it, the preview doesn't",
  comment: "Hidden on GitHub, but sent",
  image: "An image from outside GitHub: GitHub fetches it",
  hidden: "An invisible character",
  link: "A link that reads as another address",
};
const USUAL: Partial<Record<TextFlag["kind"], string>> = {
  mention: "Notifies or links on GitHub",
  link: "Links to",
};

const short = (sha: string) => sha.slice(0, 7);

/** "in 6 days", "in 3 hours", "within the hour". */
export function expiresIn(iso: string, now: number): string {
  const hours = Math.floor((Date.parse(iso) - now) / 3_600_000);
  if (hours >= 48) return `in ${Math.floor(hours / 24)} days`;
  if (hours >= 1) return `in ${hours} hour${hours === 1 ? "" : "s"}`;
  return "within the hour";
}

/** The comment's diff lines as a patch PatchView draws, numbered as at the proposal's commit. */
export function patchOf(context: readonly DiffLine[]): string {
  const oldStart = context.find((l) => l.old !== null)?.old ?? 1;
  const newStart = context.find((l) => l.new !== null)?.new ?? 1;
  const olds = context.filter((l) => l.old !== null).length;
  const news = context.filter((l) => l.new !== null).length;
  const sign = { add: "+", del: "-", ctx: " " } as const;
  return [
    `@@ -${oldStart},${olds} +${newStart},${news} @@`,
    ...context.map((l) => sign[l.kind] + l.text),
  ].join("\n");
}

const placeOf = (c: { path: string; line: number; startLine: number | null; side: string }) =>
  `${visible(c.path)}:${c.startLine !== null ? `${c.startLine}-` : ""}${c.line}${c.side === "left" ? " (old side)" : ""}`;

export function ProposalBody({
  proposal: p,
  place = "chat",
  decided = false,
  onOpen = (view) => openView(view, "right"),
  onAnswering,
  onFailed,
}: {
  proposal: Proposal;
  /** Where the card is: the PR's own page needs no way to open it, and a deck hides chips. */
  place?: "chat" | "deck" | "page";
  /** Decided elsewhere while the card stays (Needs you): its decisions are out of use. */
  decided?: boolean;
  onOpen?: (view: ViewRef) => void;
  onAnswering?: (motion: "left" | "right") => void;
  onFailed?: (message: string) => void;
}) {
  usePullsLoad();
  const waiting = p.status === "waiting";
  const detail = usePrDetail(p.repo, p.number, waiting);
  const pr = detail.state === "ready" ? detail.value.pr : null;
  const head = pr?.headOid ?? null;
  const desk = useSyncExternalStore(desks.subscribe, desks.get).get(p.id);
  const stale = desk?.draft != null && desk.draft.revision !== p.revision;
  const draft = p.sent ? sentDraft(p) : desk?.draft && !stale ? desk.draft : draftOf(p);
  const setDraft = (d: Draft) => changeDesk(p, { draft: d });
  useEffect(() => {
    if (waiting && !desk) changeDesk(p, {});
  }, [waiting, desk, p]);
  // The head this card has shown: a push while it is open is news, as a revision is.
  const [seenHead, setSeenHead] = useState(head);
  if (seenHead === null && head !== null) setSeenHead(head);
  const revised = desk !== undefined && desk.seen !== p.revision;
  // A click meant for what was here before can't send this: Approve waits for a fresh look.
  const changed = revised || (seenHead !== null && head !== null && seenHead !== head);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [declining, setDeclining] = useState(false);
  const status = STATUS[p.status];
  const open = waiting && !decided && !busy;
  const outdated = head !== null && head !== p.commit;
  const approved = approvedOf(p, draft);
  const problem = draftProblem(p, draft);

  const approve = () => {
    setBusy(true);
    setError(undefined);
    onAnswering?.("right");
    approveProposal(p, head!, approved).then(
      () => {
        clearDesk(p.id);
        setBusy(false);
      },
      (e: unknown) => {
        setBusy(false);
        setError(errorText(e));
        // A refusal may be about the PR's head: the next click is on the one it has now.
        if (detail.state === "ready") detail.refresh();
        onFailed?.(errorText(e));
      },
    );
  };

  return (
    <div
      className="flex min-w-0 scroll-mt-12 flex-col gap-3 text-sm outline-none"
      data-proposal={p.id}
      tabIndex={-1}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-start gap-2">
          <GitPullRequestIcon
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <h3 className="min-w-0 flex-1 basis-40 font-medium break-words">
            Proposed on {p.repo}#{p.number} <span className="font-normal">{visible(p.title)}</span>
          </h3>
          <Badge
            variant="outline"
            className={cn("shrink-0 border-transparent", status.tone, status.soft)}
          >
            {status.label}
          </Badge>
          {place !== "page" && (
            <Button
              size="xs"
              variant="outline"
              aria-label={`Open PR #${p.number}`}
              onClick={() =>
                onOpen({ kind: "pulls.pr", params: { repo: p.repo, number: String(p.number) } })
              }
            >
              <ArrowUpRightIcon data-icon="inline-start" />
              Open
            </Button>
          )}
        </div>
        <p className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
          <span>From</span>
          {p.proposedBy === "user" ? (
            "you"
          ) : !p.proposerSession ? (
            "an agent outside dev-hub's sessions"
          ) : place === "deck" ? (
            visible(p.proposerTitle ?? "a session")
          ) : (
            <Mention kind="session" target={p.proposerSession} />
          )}
          {p.revision > 1 && <span>· revision {p.revision}</span>}
          <span>· on {short(p.commit)}</span>
          {waiting && <span>· expires {expiresIn(p.expiresAt, Date.now())}</span>}
        </p>
      </div>
      <blockquote className="border-l-2 border-border pl-3 break-words whitespace-pre-wrap">
        {visible(p.reason)}
      </blockquote>
      {waiting && revised && (
        <Note tone="info">
          The session revised it: this is revision {p.revision}.
          {stale && " Your edits were to an earlier revision, and are set aside."}
        </Note>
      )}
      {waiting && outdated && (
        <Note tone="warning">
          Proposed on {short(p.commit)}; the PR has new commits (now {short(head)}). Line comments
          stay on the lines the session read; those whose code changed say so.
        </Note>
      )}
      {waiting && (pr?.state === "merged" || pr?.state === "closed") && (
        <Note tone="info">The PR is {pr.state} now.</Note>
      )}
      <ol className="flex min-w-0 flex-col gap-3">
        {p.actions.map((a, of) => (
          <ActionItem
            key={of}
            p={p}
            of={of}
            action={a}
            draft={draft}
            setDraft={setDraft}
            editable={open}
            outdated={waiting && outdated}
            threads={detail.state === "ready" ? detail.value.threads : null}
            result={p.results?.find((r) => r.of === of)}
          />
        ))}
      </ol>
      {p.status === "declined" && (
        <p className="text-muted-foreground">
          You declined it{p.declineReason ? ":" : "."}{" "}
          {p.declineReason && (
            <span className="break-words whitespace-pre-wrap text-foreground">
              {p.declineReason}
            </span>
          )}
        </p>
      )}
      {p.status === "sending" && (
        <p role="status" className="flex items-center gap-2 text-muted-foreground">
          <Spinner /> Sending to GitHub…
        </p>
      )}
      {/* The decision stays in view over a long proposal, with what it sends and why it can't. */}
      {waiting && (
        <div
          className={cn(
            "sticky z-10 flex min-w-0 flex-col gap-2 border-t bg-card py-2.5",
            // The deck pads its scroller (p-5): the foot goes over that too, so nothing shows under it.
            place === "deck" ? "-bottom-5" : "bottom-0",
          )}
        >
          {error && (
            <p role="alert" className="break-words text-status-danger">
              {error}
            </p>
          )}
          {!decided && (
            <p className="text-xs break-words text-muted-foreground">
              {detail.state === "error" ? (
                <span className="text-status-danger">The PR didn't load: {detail.message}</span>
              ) : changed ? (
                revised ? (
                  `Revision ${p.revision} came since you opened it: look it over first.`
                ) : (
                  "New commits since you opened it: look it over first."
                )
              ) : problem ? (
                problem
              ) : !head ? (
                "Reading the PR…"
              ) : (
                <>Sends as you: {sendsWords(p, approved)}.</>
              )}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={!open || !head || changed || problem !== null}
              onClick={approve}
            >
              {busy && <Spinner />}
              Approve and send
            </Button>
            <Button size="sm" variant="outline" disabled={!open} onClick={() => setDeclining(true)}>
              Decline
            </Button>
            {changed && open && (
              <Button
                key={`${p.revision} ${head}`}
                size="sm"
                variant="outline"
                onClick={() => {
                  changeDesk(p, stale ? { seen: p.revision, draft: null } : { seen: p.revision });
                  setSeenHead(head);
                }}
              >
                I've looked
              </Button>
            )}
            {detail.state === "error" && open && (
              <Button size="sm" variant="outline" onClick={detail.refresh}>
                Retry
              </Button>
            )}
          </div>
        </div>
      )}
      <DeclineDialog
        proposal={p}
        open={declining && open}
        onClose={() => setDeclining(false)}
        onAnswering={onAnswering}
        onFailed={onFailed}
      />
    </div>
  );
}

function DeclineDialog(props: {
  proposal: Proposal;
  open: boolean;
  onClose: () => void;
  onAnswering?: (motion: "left") => void;
  onFailed?: (message: string) => void;
}) {
  const { proposal: p } = props;
  const id = useId();
  const reason = useSyncExternalStore(desks.subscribe, desks.get).get(p.id)?.reason ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = () => {
    setBusy(true);
    setError(undefined);
    props.onAnswering?.("left");
    declineProposal(p, reason).then(
      () => {
        clearDesk(p.id);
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
  return (
    <Dialog open={props.open} onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Decline what is proposed on #{p.number}?</DialogTitle>
          <DialogDescription>
            Nothing is sent to GitHub.
            {p.proposedBy === "agent" && p.proposerSession && " The session reads your reason."}
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor={id}>Reason (optional)</FieldLabel>
          <Textarea
            id={id}
            value={reason}
            maxLength={2000}
            onChange={(e) => changeDesk(p, { reason: e.target.value })}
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

function Note({ tone, children }: { tone: "info" | "warning"; children: ReactNode }) {
  const Icon = tone === "warning" ? TriangleAlertIcon : InfoIcon;
  return (
    <p
      className={cn(
        "flex gap-2 rounded-md px-3 py-2",
        tone === "warning"
          ? "bg-status-warning-soft text-status-warning"
          : "bg-status-info-soft text-status-info",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/** What became of an item beside what was proposed: left out, or changed by the person. */
function Change({ p, keep, edited }: { p: Proposal; keep: boolean; edited: boolean }) {
  const waiting = p.status === "waiting";
  if (keep && !edited) return null;
  return (
    <span className="shrink-0 text-xs text-muted-foreground">
      {!keep ? (waiting ? "Won't be sent" : "Left out by you") : "Edited by you"}
    </span>
  );
}

type ItemProps = {
  p: Proposal;
  of: number;
  action: Action;
  draft: Draft;
  setDraft: (d: Draft) => void;
  editable: boolean;
  outdated: boolean;
  /** The PR's threads as they are now; null while they aren't read. */
  threads: readonly ReviewThread[] | null;
  result: Result | undefined;
};

function Said({ by, text }: { by: string | null; text: string }) {
  return (
    <blockquote className="border-l-2 border-border pl-2 text-xs break-words whitespace-pre-wrap text-muted-foreground">
      {visible(by ?? "someone")}: {visible(text)}
    </blockquote>
  );
}

/** What happened on the thread after the proposal; null when nothing, or while that isn't known. */
function threadSince(a: Action, threads: readonly ReviewThread[] | null) {
  if (a.kind !== "reply" && a.kind !== "resolve") return null;
  const now = threads?.find((t) => t.id === a.threadId);
  const last = now?.comments.at(-1);
  if (!now || !last) return null;
  // The proposal keeps its start only.
  const same = a.thread.last && last.body.startsWith(a.thread.last.body.replace(/…$/, ""));
  if (!same)
    return {
      last: { author: last.author?.login ?? null, body: last.body },
      resolved: now.resolved,
    };
  return now.resolved === a.thread.resolved ? null : { last: null, resolved: now.resolved };
}

function ActionItem(props: ItemProps) {
  const { p, of, action: a, draft, setDraft, editable, result } = props;
  const d = draft.actions[of]!;
  const id = useId();
  const on =
    "thread" in a ? `${visible(a.thread.path)}${a.thread.line ? `:${a.thread.line}` : ""}` : "";
  const title =
    a.kind === "comment"
      ? "Comment"
      : a.kind === "review"
        ? "Review"
        : a.kind === "reply"
          ? `Reply on ${on}`
          : `${a.resolved ? "Resolve" : "Unresolve"} the thread on ${on}`;
  const since = p.status === "waiting" ? threadSince(a, props.threads) : null;
  const proposed = a.kind === "resolve" ? "" : a.body;
  // Nothing sent (declined, withdrawn, expired): what was proposed, no marks.
  const decided = p.sent !== null || p.status === "waiting";
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {p.status === "waiting" && (
          <Checkbox
            id={id}
            checked={d.keep}
            disabled={!editable}
            onCheckedChange={(v) => setDraft(setAction(draft, of, { keep: v === true }))}
            aria-label={`Send action ${of + 1}: ${title}`}
          />
        )}
        <Label
          htmlFor={p.status === "waiting" ? id : undefined}
          className={cn("min-w-0 font-medium break-all", !d.keep && "text-muted-foreground")}
        >
          {of + 1}. {title}
        </Label>
        {decided && (
          <Change
            p={p}
            keep={d.keep}
            edited={d.body !== proposed || (a.kind === "review" && d.event !== a.event)}
          />
        )}
        {result && (
          <span className={cn("ml-auto shrink-0 text-xs", RESULT[result.status].tone)}>
            {RESULT[result.status].label}
            {result.url && (
              <>
                {" · "}
                <a href={result.url} target="_blank" rel="noreferrer" className="underline">
                  on GitHub
                </a>
              </>
            )}
          </span>
        )}
      </div>
      {result?.error && <p className="text-xs text-status-danger">{result.error}</p>}
      {(a.kind === "reply" || a.kind === "resolve") && a.thread.last && (
        <Said by={a.thread.last.author} text={a.thread.last.body} />
      )}
      {since && (
        <>
          <p className="text-xs text-status-warning">
            {since.last
              ? "New on the thread since:"
              : `${since.resolved ? "Resolved" : "Reopened"} since.`}
          </p>
          {since.last && <Said by={since.last.author} text={since.last.body} />}
        </>
      )}
      {a.kind === "review" && (
        <div className="flex items-center gap-2 text-xs">
          <Label htmlFor={p.status === "waiting" ? `${id}-event` : undefined} className="text-xs">
            Your review
          </Label>
          {p.status === "waiting" ? (
            <NativeSelect
              id={`${id}-event`}
              size="sm"
              value={d.event ?? a.event}
              disabled={!editable || !d.keep}
              onChange={(e) =>
                setDraft(setAction(draft, of, { event: e.target.value as ReviewEvent }))
              }
            >
              {(Object.keys(EVENTS) as ReviewEvent[]).map((e) => (
                <NativeSelectOption key={e} value={e}>
                  {EVENTS[e]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            <span>{EVENTS[d.event ?? a.event]}</span>
          )}
        </div>
      )}
      {a.kind !== "resolve" && (
        <Body
          label={`text of action ${of + 1}`}
          text={d.body}
          proposed={proposed}
          muted={!d.keep}
          editable={editable && d.keep}
          onChange={(body) => setDraft(setAction(draft, of, { body }))}
          empty={a.kind === "review" ? "No body." : undefined}
        />
      )}
      {a.kind === "review" && a.comments.length > 0 && (
        <LineComments {...props} comments={a.comments} marks={decided} />
      )}
    </li>
  );
}

type CommentsProps = ItemProps & { comments: StoredComment[]; marks: boolean };

function LineComments(props: CommentsProps) {
  // The files are read only when the PR moved on: then a comment may sit on changed code.
  const files = usePrFiles(props.p.repo, props.p.number, props.outdated);
  return (
    <>
      {props.outdated && files.state !== "ready" && (
        <p role="status" className="flex items-center gap-2 text-xs text-status-warning">
          {files.state === "error" ? (
            <>
              Couldn't check which lines changed: {files.message}
              <Button size="xs" variant="outline" onClick={files.refresh}>
                Retry
              </Button>
            </>
          ) : (
            "Checking which lines changed…"
          )}
        </p>
      )}
      <CommentList
        {...props}
        files={props.outdated && files.state === "ready" ? files.value : null}
      />
    </>
  );
}

function CommentList({
  p,
  of,
  comments,
  draft,
  setDraft,
  editable,
  marks,
  files,
}: CommentsProps & { files: PrFiles | null }) {
  const d = draft.actions[of]!;
  return (
    <ul className="flex min-w-0 flex-col gap-2" aria-label="Line comments">
      {comments.map((c, k) => {
        const file = files?.files.find((f) => f.path === c.path);
        return (
          <CommentItem
            key={k}
            p={p}
            k={k}
            comment={c}
            kept={d.comments[k]!}
            marks={marks && d.keep}
            moved={files !== null && movedSince(c, file?.patch ?? null)}
            editable={editable && d.keep}
            onChange={(change) => setDraft(setComment(draft, of, k, change))}
          />
        );
      })}
    </ul>
  );
}

function CommentItem({
  p,
  k,
  comment: c,
  kept,
  marks,
  moved,
  editable,
  onChange,
}: {
  p: Proposal;
  k: number;
  comment: StoredComment;
  kept: { keep: boolean; body: string };
  marks: boolean;
  moved: boolean;
  editable: boolean;
  onChange: (change: { keep?: boolean; body?: string }) => void;
}) {
  const id = useId();
  const patch = useMemo(() => patchOf(c.context), [c.context]);
  const marked = useMemo(() => {
    const on = new Set(
      c.context.filter((l) => l.marked).map((l) => (c.side === "left" ? l.old : l.new)),
    );
    return (side: "left" | "right", line: number) => side === c.side && on.has(line);
  }, [c.context, c.side]);
  return (
    <li className="flex min-w-0 flex-col gap-1.5 rounded-md bg-muted/40 p-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
        {p.status === "waiting" && (
          <Checkbox
            id={id}
            checked={kept.keep}
            disabled={!editable}
            onCheckedChange={(v) => onChange({ keep: v === true })}
            aria-label={`Send line comment ${k + 1} on ${placeOf(c)}`}
          />
        )}
        <Label
          htmlFor={p.status === "waiting" ? id : undefined}
          className="min-w-0 font-mono text-xs break-all"
        >
          {placeOf(c)}
        </Label>
        {marks && <Change p={p} keep={kept.keep} edited={kept.body !== c.body} />}
        {moved && (
          <Badge
            variant="outline"
            className="ml-auto shrink-0 border-transparent bg-status-warning-soft text-status-warning"
          >
            The code here changed since
          </Badge>
        )}
      </div>
      <div
        data-deck-nodrag
        className="min-w-0 overflow-hidden rounded border border-border bg-background"
      >
        <PatchView
          patch={patch}
          marked={marked}
          hunks={false}
          label={`${placeOf(c)} at ${short(p.commit)}`}
          language={languageOf(c.path)}
        />
      </div>
      <Body
        label={`text of line comment ${k + 1} on ${placeOf(c)}`}
        text={kept.body}
        proposed={c.body}
        muted={!kept.keep}
        editable={editable && kept.keep}
        onChange={(body) => onChange({ body })}
      />
    </li>
  );
}

/** What draws when a text can't be: the card stays, and the text with it. */
class PreviewGuard extends Component<
  { text: string; children: ReactNode },
  { failed: string | null }
> {
  state = { failed: null as string | null };
  static getDerivedStateFromError() {
    return { failed: "" };
  }
  componentDidUpdate(prev: { text: string }) {
    if (this.state.failed !== null && prev.text !== this.props.text)
      this.setState({ failed: null });
  }
  render() {
    if (this.state.failed === null) return this.props.children;
    return (
      <>
        <p className="text-xs text-status-warning">The preview can't draw this text.</p>
        <ExactText text={this.props.text} />
      </>
    );
  }
}

/** The text as it goes, each invisible character written out. */
function ExactText({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-md border px-2 py-1.5 text-xs text-muted-foreground">
      <p>The exact text:</p>
      <p className="font-mono break-words whitespace-pre-wrap">{escapeHidden(text)}</p>
    </div>
  );
}

function Flags({ text }: { text: string }) {
  const flags = useMemo(() => textFlags(text), [text]);
  // The preview draws media tags its own way, wherever they stand (media-text.ts).
  const redrawn = useMemo(() => withMedia(text) !== text, [text]);
  if (flags.length === 0 && !redrawn) return null;
  const careful = (f: TextFlag) => (f.kind === "link" ? f.posing === true : f.kind !== "mention");
  const list = (shown: TextFlag[], words: typeof CARE, className: string) =>
    shown.length > 0 && (
      <ul className={cn("flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-xs", className)}>
        {[...new Set(shown.map((f) => f.kind))].map((kind) => (
          <li key={kind} className="min-w-0 break-words">
            {words[kind]}:{" "}
            {shown
              .filter((f) => f.kind === kind)
              .map((f, i) => (
                <span key={i}>
                  {i > 0 && ", "}
                  <code className="font-mono break-all">{visible(f.detail)}</code>
                </span>
              ))}
          </li>
        ))}
      </ul>
    );
  return (
    <>
      {list(flags.filter(careful), CARE, "bg-status-warning-soft text-status-warning")}
      {list(
        flags.filter((f) => !careful(f)),
        USUAL,
        "bg-muted/60 text-muted-foreground",
      )}
      {/* What the preview leaves out, in the text exactly as it goes. */}
      {(redrawn || flags.some((f) => ["html", "comment", "hidden"].includes(f.kind))) && (
        <ExactText text={text} />
      )}
    </>
  );
}

/** A text as GitHub will show it, what the preview can't show said above it; Edit for the exact text. */
function Body({
  label,
  text,
  proposed,
  muted,
  editable,
  onChange,
  empty,
}: {
  /** "text of action 1": what the buttons and the box are named after. */
  label: string;
  text: string;
  proposed: string;
  muted: boolean;
  editable: boolean;
  onChange: (text: string) => void;
  empty?: string;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div data-deck-nodrag className="flex min-w-0 flex-col gap-1.5">
      <PreviewGuard text={text}>
        <Flags text={text} />
      </PreviewGuard>
      {editing && editable ? (
        <Textarea
          aria-label={`The ${label}`}
          value={text}
          autoFocus
          className="min-h-24 font-mono text-xs"
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <div
          role="group"
          aria-label={`Preview of the ${label}`}
          className={cn("min-w-0 break-words", muted && "text-muted-foreground")}
        >
          <PreviewGuard text={text}>
            <GitHubText text={text} empty={empty} />
          </PreviewGuard>
        </div>
      )}
      {editable && (
        <div className="flex gap-1">
          <Button
            size="xs"
            variant="ghost"
            aria-label={`${editing ? "Preview" : "Edit"} the ${label}`}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "Preview" : "Edit"}
          </Button>
          {text !== proposed && (
            <Button
              size="xs"
              variant="ghost"
              aria-label={`Reset the ${label} to what was proposed`}
              onClick={() => onChange(proposed)}
            >
              Reset
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The proposal a call answered with, or null while it runs or when it failed. Only the id,
 * read off the answer's start: a chat keeps the first few thousand characters of it.
 */
export function proposalIdOf(props: ToolViewProps): string | null {
  if (props.status !== "done" || !props.result) return null;
  return /^\s*\{\s*"proposal"\s*:\s*\{\s*"id"\s*:\s*"(pp_[\w-]+)"/.exec(props.result)?.[1] ?? null;
}

/** The card under a session's pulls.propose and pulls.reviseProposal calls, as it stands now. */
export function ProposalToolCard(props: ToolViewProps) {
  const id = proposalIdOf(props);
  return id ? <ToolCard id={id} /> : null;
}

function ToolCard({ id }: { id: string }) {
  const load = useProposalsLoad();
  const proposal = useProposal(id);
  return (
    <div className="mt-1 ml-6 flex max-w-2xl flex-col rounded-md border border-border bg-card p-3 text-sm">
      {proposal ? <ProposalBody proposal={proposal} /> : <NotKnown load={load} />}
    </div>
  );
}

/** Why a call's proposal can't be answered: its state isn't loaded, or is no longer listed. */
function NotKnown({ load }: { load: Load }) {
  if (load.state === "loading") return <span role="status">Reading how it stands…</span>;
  if (load.state === "ready") return <>Decided a while ago; it is no longer listed.</>;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-status-danger">How it stands didn't load: {load.message}</span>
      <Button size="xs" variant="outline" onClick={() => void reloadProposals()}>
        Retry
      </Button>
    </span>
  );
}
