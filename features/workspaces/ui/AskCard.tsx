// Needs you's card for a workspace whose only blocker is uncommitted changes
// (workspace-cleanup-ask.md 2.6): what would be lost, the changes themselves on request, and
// Keep or Remove anyway. Remove anyway sends the fingerprint of what the card shows, so dev-hub
// refuses when the changes are no longer those. When the ask comes back with other changes, the
// card says so, opens them, and takes no Remove anyway until they are on screen (`Look`).

import {
  callVerb,
  errorText,
  useItem,
  type NeedsYouCardProps,
  type ViewRef,
} from "@dev-hub/core/client";
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  cn,
  languageOf,
  PatchView,
  Spinner,
} from "@dev-hub/core/ui";
import { ArrowUpRightIcon, ChevronRightIcon, FolderGit2Icon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Ask } from "../contract.ts";
import { asksStore, looks, projectNames, type Look } from "./asks.ts";

/** Files listed before "and N more". */
const LISTED = 8;

type FileDiff = { path: string; status: string; patch: string | null; note?: string };
type Diff = { files: FileDiff[]; truncated: boolean; count: number; fingerprint: string };

/** git status's two letters, in a word. */
export function changeWord(status: string): string {
  if (status === "??") return "New";
  if (/U|AA|DD/.test(status)) return "Conflict";
  if (status.includes("D")) return "Deleted";
  if (/[AC]/.test(status)) return "New";
  return "Changed";
}

const changesIn = (n: number) => `uncommitted changes in ${n} file${n === 1 ? "" : "s"}`;

/** A path with its folder cut first, so the file's name stays readable. */
function FileLine({ file }: { file: { path: string; status: string } }) {
  const cut = file.path.lastIndexOf("/") + 1;
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-xs">
      <span className="w-16 shrink-0 text-muted-foreground">{changeWord(file.status)}</span>
      <span className="flex min-w-0 font-mono" title={file.path}>
        <span className="min-w-0 truncate">{file.path.slice(0, cut)}</span>
        <span className="max-w-full shrink-0 truncate">{file.path.slice(cut)}</span>
      </span>
    </div>
  );
}

/** Changes just drawn in place of others wait this long before Remove anyway works: no double click. */
const LOOK_MS = 1_000;

/**
 * The changes, read when first shown, when the ask's changes differ, and with each new `read`.
 * `onShown` hears what is on screen, after `hold`.
 */
function Changes({
  ask,
  read,
  hold,
  onShown,
}: {
  ask: Ask;
  read: number;
  hold: boolean;
  onShown: (diff: Diff) => void;
}) {
  // The last changes read stay, dimmed, while they are read again, so the card doesn't jump.
  const [diff, setDiff] = useState<Diff>();
  const [problem, setProblem] = useState<string>();
  const [reading, setReading] = useState(true);
  const [tries, setTries] = useState(0);
  const shown = useRef({ onShown, hold });
  shown.current = { onShown, hold };
  const { projectId, workspaceId, fingerprint } = ask;
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setReading(true);
    setProblem(undefined);
    callVerb<Diff>("workspaces.diff", { projectId, workspaceId }).then(
      (value) => {
        if (!live) return;
        setDiff(value);
        setReading(false);
        timer = setTimeout(() => shown.current.onShown(value), shown.current.hold ? LOOK_MS : 0);
      },
      (error: unknown) => {
        if (!live) return;
        setReading(false);
        setProblem(errorText(error));
      },
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [projectId, workspaceId, fingerprint, read, tries]);
  if (!diff && reading) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Spinner />
        Reading the changes
      </p>
    );
  }
  if (problem !== undefined || !diff) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span role="alert" className="min-w-0 break-words text-status-danger">
          {problem}
        </span>
        <Button variant="outline" size="xs" onClick={() => setTries((n) => n + 1)}>
          Try again
        </Button>
      </div>
    );
  }
  const { files, truncated, count } = diff;
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-3", reading && "opacity-50")}
      aria-busy={reading}
      data-deck-nodrag
    >
      {files.length === 0 ? (
        <p className="text-xs text-muted-foreground">No uncommitted changes now.</p>
      ) : null}
      {truncated || count > files.length ? (
        <p className="text-xs text-muted-foreground">
          Too much to show here: some changes are left out. Open the folder to see them all.
        </p>
      ) : null}
      {files.map((f) => (
        <div key={f.path} className="flex min-w-0 flex-col gap-1">
          <FileLine file={f} />
          {f.patch === null || f.note ? (
            <p className="text-xs break-words text-muted-foreground">
              {f.note ?? "Can't be shown"}
            </p>
          ) : null}
          {f.patch === null ? null : (
            <PatchView
              patch={f.patch}
              label={`Changes to ${f.path}`}
              language={languageOf(f.path)}
              className="rounded-md border border-border"
            />
          )}
        </div>
      ))}
    </div>
  );
}

/** The ticket's title, read once for the heading; the key alone until then or without it. */
function useTicketTitle(ask: Ask | undefined): string | null {
  const [title, setTitle] = useState<string | null>(null);
  const projectId = ask?.projectId;
  const ticketId = ask?.ticketId;
  useEffect(() => {
    if (!projectId || !ticketId) return;
    let live = true;
    callVerb<{ ticket: { title: string } }>("tickets.get", { projectId, ticketId }).then(
      ({ ticket }) => live && setTitle(ticket.title),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [projectId, ticketId]);
  return title;
}

/** The ask while it waits, else the last one seen (a card leaves as it was). */
function useLastAsk(id: string): Ask | undefined {
  const now = useItem(asksStore, id);
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  return now ?? last;
}

const firstLook = (ask: Ask): Look => ({
  ask: ask.fingerprint,
  seen: ask.fingerprint,
  changed: false,
  files: null,
});

/** What the person has seen of an ask, the same when its card is drawn again. */
function useLook(ask: Ask | undefined) {
  const [, redraw] = useState(0);
  if (!ask) return null;
  const id = ask.workspaceId;
  let look = looks.get(id) ?? firstLook(ask);
  // Other changes than the card last drew: nothing of them has been seen.
  if (look.ask !== ask.fingerprint) {
    look = { ask: ask.fingerprint, seen: null, changed: true, files: null };
  }
  // A card on its way out leaves nothing for the next ask of its workspace.
  if (asksStore.getState().items.has(id)) looks.set(id, look);
  const set = (next: Partial<Look>) => {
    // An answer late for other changes, or for an ask that went, changes nothing.
    if (looks.get(id)?.ask !== ask.fingerprint) return;
    looks.set(id, { ...looks.get(id)!, ...next });
    redraw((n) => n + 1);
  };
  return { look, set };
}

export function AskCard({ id, gone, onAnswering, onFailed, onOpen }: NeedsYouCardProps) {
  const ask = useLastAsk(id);
  const title = useTicketTitle(ask);
  const names = useSyncExternalStore(projectNames.subscribe, projectNames.get);
  const looked = useLook(ask);
  const [busy, setBusy] = useState<"keep" | "remove" | "clean">();
  const [error, setError] = useState<string>();
  const [wanted, setWanted] = useState(false);
  const [read, setRead] = useState(0);
  const toggle = useRef<HTMLButtonElement>(null);
  if (!ask || !looked) return null;
  const { look, set } = looked;
  // Changes not seen yet are open until they are on screen, and stay open then.
  const open = wanted || look.seen === null;
  if (open && !wanted) setWanted(true);
  const onShown = (diff: Diff) => {
    const { fingerprint, count, files } = diff;
    set({
      // Changes that can't be pinned can't be removed; with none, only a clean folder may go.
      seen: fingerprint || (count > 0 ? null : "none"),
      ...(fingerprint === ask.fingerprint ? {} : { changed: true, files: { count, files } }),
    });
  };
  const answer = (what: "keep" | "remove" | "clean") => {
    setBusy(what);
    setError(undefined);
    onAnswering(what === "keep" ? "left" : "right");
    const where = { projectId: ask.projectId, workspaceId: ask.workspaceId };
    (what === "keep"
      ? callVerb("workspaces.keep", where)
      : what === "remove"
        ? callVerb("workspaces.removeAnyway", { ...where, fingerprint: look.seen })
        : // Never discards anything, whatever the command has learnt since.
          callVerb("workspaces.remove", { ...where, requireMerged: ask.requireMerged })
    ).catch((err: unknown) => {
      // Answered, it stays out of use until it leaves; refused, it is the person's again.
      setBusy(undefined);
      setError(errorText(err));
      onFailed(errorText(err));
      // What was on screen may be why: read again before another try.
      if (what === "remove" && (wanted || look.seen !== ask.fingerprint)) {
        set({ seen: null });
        setRead((n) => n + 1);
      }
      // The pressed button went out of use, which drops the focus; the changes are next to look at.
      requestAnimationFrame(() => toggle.current?.focus());
    });
  };
  const name = title ? `${ask.ticketKey} ${title}` : ask.ticketKey;
  const ticket: ViewRef = { kind: "ticket", params: { id: ask.ticketId } };
  const project = names.get(ask.projectId);
  const off = gone !== null || busy !== undefined;
  const { files, count } = look.files ?? ask;
  const more = count - Math.min(LISTED, files.length);
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm" data-workspace-ask={id}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <h3 className="min-w-0 flex-1 basis-40 truncate font-medium" title={name}>
          {name}
        </h3>
        <Badge
          variant="outline"
          className="border-transparent bg-status-waiting-soft text-status-waiting"
        >
          Workspace cleanup
        </Badge>
        <Button
          variant="outline"
          size="xs"
          aria-label={`Open ticket ${ask.ticketKey}`}
          onClick={() => onOpen(ticket)}
        >
          <ArrowUpRightIcon data-icon="inline-start" />
          Open
        </Button>
        <div className="flex w-full min-w-0 flex-wrap gap-2 text-xs text-muted-foreground">
          {project ? <span className="min-w-0 truncate">{project}</span> : null}
          <span className="min-w-0 truncate" title={ask.askedBy}>
            asked by the trigger {ask.askedBy}
          </span>
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <p>Remove this workspace? It has {changesIn(count)}, which would be lost.</p>
        <p
          data-deck-nodrag
          className="truncate font-mono text-xs text-muted-foreground"
          title={ask.path}
        >
          {ask.path}
        </p>
        <p className="text-xs break-words text-muted-foreground">
          The folder goes, with the files git ignores in it, such as .env.
          {ask.branch && ask.kind === "worktree"
            ? ` Commits stay on the branch ${ask.branch}.`
            : ""}
        </p>
      </div>
      {look.changed ? (
        <p role="status" className="text-status-warning">
          The changes are different now. Look at them before removing.
        </p>
      ) : null}
      <Collapsible open={open} onOpenChange={setWanted} className="flex min-w-0 flex-col gap-2">
        {open ? null : (
          <div
            className="flex min-w-0 flex-col gap-1"
            aria-label="Changed files"
            role="group"
            data-deck-nodrag
          >
            {files.slice(0, LISTED).map((f) => (
              <FileLine key={f.path} file={f} />
            ))}
            {more > 0 ? <p className="text-xs text-muted-foreground">and {more} more</p> : null}
          </div>
        )}
        <CollapsibleTrigger asChild>
          <Button ref={toggle} variant="ghost" size="xs" className="self-start">
            <ChevronRightIcon data-icon="inline-start" className={open ? "rotate-90" : undefined} />
            {open ? "Hide the changes" : "Show the changes"}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Changes ask={ask} read={read} hold={look.seen === null} onShown={onShown} />
        </CollapsibleContent>
      </Collapsible>
      {/* Always in reach: a long list of changes scrolls behind it. */}
      <div className="sticky -bottom-5 -mx-5 -mb-5 flex flex-col gap-2 border-t border-border bg-card px-5 py-3">
        {ask.forceSupported ? null : (
          <p id={`ask-${id}-why`} className="text-muted-foreground">
            Your workspace command can't discard changes (its status doesn't answer removeForce).
            Commit or discard them in the folder, then remove it here.
          </p>
        )}
        {error ? (
          <p role="alert" className="break-words text-status-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={off} onClick={() => answer("keep")}>
            {busy === "keep" ? <Spinner /> : null}
            Keep
          </Button>
          {ask.forceSupported ? null : (
            <Button variant="outline" disabled={off} onClick={() => answer("clean")}>
              {busy === "clean" ? <Spinner /> : null}
              Remove if clean
            </Button>
          )}
          <Button
            variant="destructive"
            disabled={off || look.seen === null || !ask.forceSupported}
            aria-describedby={ask.forceSupported ? undefined : `ask-${id}-why`}
            onClick={() => answer("remove")}
          >
            {busy === "remove" ? <Spinner /> : null}
            Remove anyway
          </Button>
        </div>
      </div>
    </div>
  );
}
