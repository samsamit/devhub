// Writing to GitHub from the Pull request tab (docs/specs/ticket-page.md 8, ADR 0009): a
// comment, a reply in a review thread, resolving or unresolving a thread, a review
// (approve, request changes, comment) and a merge behind a confirm. Each calls one of
// pulls' write verbs, which are the person's alone (`agents: false`): core refuses every
// agent, the CLI and MCP. After a write the PR is read again.

import { callVerb, errorText } from "@dev-hub/core/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  NativeSelect,
  NativeSelectOption,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
} from "@dev-hub/core/ui";
import { CheckIcon, GitMergeIcon, MessageSquareIcon } from "lucide-react";
import { createContext, useContext, useState, type FormEvent } from "react";
import type { PrHeader, ReviewThread } from "../detail-types.ts";
import { projectOn } from "./detail-data.ts";

/** The PR the writes go to, and how to show what they changed. */
type Target = { repo: string; number: number; refresh: () => void };
const TargetContext = createContext<Target | null>(null);
export const WriteTarget = TargetContext.Provider;
/** The PR in view (its repo and number), or null outside a Pull request tab. */
export const usePrTarget = () => useContext(TargetContext);

/**
 * Drafts by PR and place (the comment box, a thread's reply), kept while dev-hub is open,
 * so switching sub-tabs (which unmounts them) doesn't lose what was typed.
 */
const drafts = new Map<string, string>();
function useDraft(place: string): [string, (text: string) => void] {
  const target = useContext(TargetContext);
  const key = `${target?.repo}#${target?.number} ${place}`;
  const [text, setText] = useState(() => drafts.get(key) ?? "");
  const set = (next: string) => {
    if (next) drafts.set(key, next);
    else drafts.delete(key);
    setText(next);
  };
  return [text, set];
}

/** Calls a write verb for the PR in view; gives a function, its busy flag and its error. */
function useWrite() {
  const target = useContext(TargetContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (verb: string, input: Record<string, unknown>): Promise<boolean> => {
    if (!target) return false;
    const projectId = projectOn(target.repo);
    if (!projectId) {
      setError(`No project here pushes to ${target.repo} any more.`);
      return false;
    }
    setBusy(true);
    setError(undefined);
    try {
      await callVerb(verb, { projectId, number: target.number, ...input });
      target.refresh();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error, ready: target !== null };
}

function Problem({ error }: { error: string | undefined }) {
  return error ? (
    <p role="alert" className="text-xs text-status-danger">
      {error}
    </p>
  ) : null;
}

/** At the conversation's end: a comment on the PR. */
export function CommentBox() {
  const { run, busy, error, ready } = useWrite();
  const [text, setText] = useDraft("comment");
  if (!ready) return null;
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (await run("pulls.comment", { body: text })) setText("");
  };
  return (
    <form onSubmit={send} className="flex flex-col gap-2 rounded-lg border p-3">
      <label htmlFor="pr-comment" className="text-sm font-medium">
        Add a comment
      </label>
      <Textarea
        id="pr-comment"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Markdown, posted on GitHub as you"
        rows={3}
      />
      <Problem error={error} />
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={busy || !text.trim()}>
          {busy ? <Spinner /> : <MessageSquareIcon />}
          Comment
        </Button>
      </div>
    </form>
  );
}

/** Under a review thread: Reply, and Resolve or Unresolve. */
export function ThreadActions({ thread }: { thread: ReviewThread }) {
  const { run, busy, error, ready } = useWrite();
  const [text, setText] = useDraft(`reply ${thread.id}`);
  const [replying, setReplying] = useState(text !== "");
  if (!ready) return null;
  const reply = async (e: FormEvent) => {
    e.preventDefault();
    if (await run("pulls.reply", { threadId: thread.id, body: text })) {
      setText("");
      setReplying(false);
    }
  };
  const id = `reply-${thread.id}`;
  return (
    <div className="flex flex-col gap-2 border-t px-3 py-2">
      {replying ? (
        <form
          onSubmit={reply}
          onKeyDown={(e) => e.key === "Escape" && setReplying(false)}
          className="flex flex-col gap-2"
        >
          <label htmlFor={id} className="sr-only">
            Reply on {thread.path}
          </label>
          <Textarea
            id={id}
            autoFocus
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Reply, posted on GitHub as you"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="xs" onClick={() => setReplying(false)}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={busy || !text.trim()}>
              {busy && <Spinner />}
              Reply
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="xs" onClick={() => setReplying(true)}>
            Reply
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() =>
              void run("pulls.resolveThread", { threadId: thread.id, resolved: !thread.resolved })
            }
          >
            {busy ? <Spinner /> : <CheckIcon />}
            {thread.resolved ? "Unresolve" : "Resolve"}
          </Button>
        </div>
      )}
      <Problem error={error} />
    </div>
  );
}

const EVENTS = {
  approve: "Approve",
  requestChanges: "Request changes",
  comment: "Comment",
} as const;

/** In the PR's header: a review, with its verdict and a note. */
export function ReviewButton() {
  const { run, busy, error, ready } = useWrite();
  const [open, setOpen] = useState(false);
  const [event, setEvent] = useState<keyof typeof EVENTS>("approve");
  const [text, setText] = useState("");
  if (!ready) return null;
  const needsText = event !== "approve";
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (await run("pulls.review", { event, body: text })) {
      setText("");
      setOpen(false);
    }
  };
  return (
    // While the review is being sent it stays open, so GitHub's answer shows.
    <Popover open={open} onOpenChange={(next) => (busy && !next ? undefined : setOpen(next))}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="xs">
          Write a review
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <form onSubmit={send} className="flex flex-col gap-3">
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={event}
            onValueChange={(v) => v && setEvent(v as keyof typeof EVENTS)}
            aria-label="Your review"
          >
            {Object.entries(EVENTS).map(([value, label]) => (
              <ToggleGroupItem key={value} value={value}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <label htmlFor="pr-review" className="sr-only">
            Review note
          </label>
          <Textarea
            id="pr-review"
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={needsText ? "What to change or say (needed)" : "A note (optional)"}
          />
          <Problem error={error} />
          <Button type="submit" size="sm" disabled={busy || (needsText && !text.trim())}>
            {busy && <Spinner />}
            Submit review
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

const METHODS = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
} as const;

/** In the PR's header, while it can merge: Merge, confirmed with its title, base and method. */
export function MergeButton({ pr }: { pr: PrHeader }) {
  const { run, busy, error, ready } = useWrite();
  const [method, setMethod] = useState<keyof typeof METHODS>("squash");
  const [open, setOpen] = useState(false);
  if (!ready || pr.state !== "open" || pr.mergeable === "conflicting") return null;
  // What GitHub's merge box would warn of; a repo without rules merges anyway.
  const warnings = [
    pr.checks === "failing" && "Some checks failed.",
    pr.checks === "running" && "Some checks are still running.",
    pr.review === "changesRequested" && "A reviewer asked for changes.",
    pr.review !== "approved" && pr.review !== "changesRequested" && "No one has approved it.",
    pr.mergeable === "unknown" && "GitHub is still checking it for conflicts.",
  ].filter((w): w is string => typeof w === "string");
  const merge = async () => {
    if (await run("pulls.merge", { method, expectedHead: pr.headOid, confirm: true })) {
      setOpen(false);
    }
  };
  return (
    // While the merge is being sent it stays open, so GitHub's answer shows.
    <AlertDialog open={open} onOpenChange={(next) => (busy && !next ? undefined : setOpen(next))}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="xs">
          <GitMergeIcon />
          Merge
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Merge #{pr.number} into {pr.baseBranch}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            “{pr.title}” merges on GitHub as you, at the commit you see here (
            {pr.headOid.slice(0, 7)}): a push since then stops it. This can't be undone from
            dev-hub.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {warnings.length > 0 && (
          <ul className="flex flex-col gap-0.5 text-sm text-status-warning">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        <label className="flex flex-col gap-1 text-sm">
          How
          <NativeSelect
            size="sm"
            value={method}
            onChange={(e) => setMethod(e.target.value as keyof typeof METHODS)}
          >
            {Object.entries(METHODS).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <Problem error={error} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            onClick={(e) => {
              // Stays open until GitHub answers, so a refusal shows here.
              e.preventDefault();
              void merge();
            }}
          >
            {busy && <Spinner />}
            Merge
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
