// "Review in a session" (docs/specs/pr-session.md 6): one dialog, hosted once for the page's
// lifetime (a background component), opened from a PR's header and from the menus of its chips
// and rows. It offers the sessions already on the PR first, then starts one through
// pulls.startSession. The PR's code may take minutes to fetch, so the dialog can be put away
// while it starts: it comes back only with a refusal.

import {
  callVerb,
  errorText,
  focusPane,
  layoutStore,
  Mention,
  observable,
  openView,
  shownIn,
  type PaneId,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
  Spinner,
  Textarea,
  type RowAction,
} from "@dev-hub/core/ui";
import { MessageSquareCodeIcon } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { ago, CODE_FAILED, type Review } from "../match.ts";
import { matchStore, statusStore, usePr, usePullsLoad } from "./data.ts";
import { usePrDetail } from "./detail-data.ts";
import { ChipMenuOpen } from "./pr-hover.tsx";

export type ReviewTarget = {
  repo: string;
  number: number;
  /** The project it runs in; asked when left out and several are on the PR's repo. */
  projectId?: string | null;
  /** Where the session opens. */
  pane: PaneId;
};

/** A start as the dialog shows it: being written, under way, or refused. */
type Start = {
  pr: ReviewTarget;
  message: string;
  /** Under way, with the PR's code to fetch or without. */
  busy: false | "code" | "plain";
  error?: string;
};

const keyOf = (pr: ReviewTarget) => `${pr.repo}#${pr.number}`;

/** What the dialog shows; null while it is closed. */
const shownStart = observable<Start | null>(null);
/** Starts under way, the dialog open on them or not. */
const running = new Map<string, Start>();
/** Refused while the dialog showed another PR: each has its turn when that closes. */
const refused: Start[] = [];
let hosted = false;

/** Gives focus back to what opened the dialog, which has no trigger of its own. */
let giveBack: (() => void) | null = null;
const focusOf = (el: Element | null | undefined) => () => {
  if (el instanceof HTMLElement && el.isConnected) el.focus();
};

export function openReview(pr: ReviewTarget, back = focusOf(document.activeElement)) {
  giveBack = back;
  shownStart.set(running.get(keyOf(pr)) ?? { pr, message: "Review this PR.", busy: false });
}
const close = () => shownStart.set(refused.shift() ?? null);

const sessionView = (id: string) => ({ kind: "session", params: { id } });
function openSession(id: string, pane: PaneId) {
  giveBack = null;
  close();
  openView(sessionView(id), pane);
  // On a phone one pane covers the other: this brings the session in view.
  focusPane(pane);
}

async function startSession(
  { pr }: Start,
  input: { projectId: string; message: string; checkout: boolean },
) {
  const key = keyOf(pr);
  if (running.has(key)) return;
  const { projectId, message, checkout } = input;
  const start: Start = { pr, message, busy: checkout ? "code" : "plain" };
  const showing = () => {
    const now = shownStart.get();
    return now !== null && keyOf(now.pr) === key;
  };
  running.set(key, start);
  shownStart.set(start);
  try {
    const { session } = await callVerb<{ session: { id: string } }>("pulls.startSession", {
      projectId,
      number: pr.number,
      prompt: message,
      checkout,
    });
    running.delete(key);
    // Put away meanwhile, it takes over no pane: the session is in the sidebar and on the PR.
    if (showing()) openSession(session.id, pr.pane);
  } catch (e) {
    running.delete(key);
    if (!hosted) return;
    const failed: Start = { ...start, busy: false, error: errorText(e) };
    // Back from being put away, it returns the focus to where the person is by now.
    if (shownStart.get() === null) giveBack = focusOf(document.activeElement);
    if (showing() || shownStart.get() === null) shownStart.set(failed);
    else refused.push(failed);
  }
}

const LABEL = "Review in a session…";

/** The menu entry on a PR's row, whose button gets the focus back; its session opens in the center. */
export const reviewActions = (pr: Omit<ReviewTarget, "pane">, row: Element | null): RowAction[] => [
  {
    type: "item",
    label: LABEL,
    icon: MessageSquareCodeIcon,
    // The dialog takes the focus the closing menu would give back.
    afterClose: true,
    onSelect: () =>
      openReview(
        { repo: pr.repo, number: pr.number, projectId: pr.projectId, pane: "center" },
        focusOf(row),
      ),
  },
];

const stop = (e: SyntheticEvent) => e.stopPropagation();
/** Longer than a hover card waits to open. */
const QUIET_MS = 600;

/**
 * A right-click menu on a PR's chip. The chip sits on a ticket's card, a button with a menu and
 * a drag of its own: neither hears of this one. The chip's hover card keeps shut while the menu
 * is open and when focus comes back from the dialog.
 */
export function ReviewMenu({ pr, children }: { pr: ReviewTarget; children: ReactNode }) {
  const [chosen, setChosen] = useState(false);
  const [open, setOpen] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const around = useRef<HTMLSpanElement>(null);
  return (
    <ContextMenu onOpenChange={setOpen}>
      <ContextMenuTrigger asChild>
        {/* A finger held on the chip opens this menu, not the card's. */}
        <span
          ref={around}
          className="contents"
          onPointerDown={(e) => e.pointerType !== "mouse" && stop(e)}
        >
          <ChipMenuOpen value={open || quiet}>{children}</ChipMenuOpen>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        onClick={stop}
        onPointerDown={stop}
        onKeyDown={stop}
        onContextMenu={stop}
        onCloseAutoFocus={(e) => {
          if (!chosen) return;
          setChosen(false);
          e.preventDefault();
          openReview(pr, () => {
            setQuiet(true);
            setTimeout(() => setQuiet(false), QUIET_MS);
            focusOf(around.current?.firstElementChild)();
          });
        }}
      >
        <ContextMenuItem onSelect={() => setChosen(true)}>
          <MessageSquareCodeIcon />
          {LABEL}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** In a PR's header; the session opens beside the PR. */
export function ReviewInSession({ pr }: { pr: ReviewTarget }) {
  return (
    <Button variant="outline" size="xs" onClick={() => openReview(pr)}>
      <MessageSquareCodeIcon />
      Review in a session
    </Button>
  );
}

type OnPr = { id: string; review: Review | null };

/** The sessions on a PR: those started to review it, newest first, then those on its branch. */
function useSessionsOn(repo: string, number: number): OnPr[] {
  // As text: the same value while nothing about this PR's sessions changes.
  const read = () => {
    const { ids, items } = matchStore.getState();
    const on = ids.flatMap((key): OnPr[] => {
      const match = items.get(key)!;
      return key.startsWith("session:") && match.repo === repo && match.prs.includes(number)
        ? [{ id: key.slice("session:".length), review: match.review ?? null }]
        : [];
    });
    return JSON.stringify(
      on.sort((a, b) => (b.review?.startedAt ?? "").localeCompare(a.review?.startedAt ?? "")),
    );
  };
  const text = useSyncExternalStore(matchStore.subscribe, read);
  return useMemo(() => JSON.parse(text) as OnPr[], [text]);
}

/** This many sessions show; the rest behind a button. */
const SHOWN = 3;

function useFirstOf(all: OnPr[]) {
  const [whole, setWhole] = useState(false);
  const more = whole ? 0 : all.length - SHOWN;
  return {
    shown: more > 0 ? all.slice(0, SHOWN) : all,
    rest:
      more > 0 ? (
        <Button type="button" variant="ghost" size="xs" onClick={() => setWhole(true)}>
          {more} more
        </Button>
      ) : null,
  };
}

/** A PR's sessions as chips, on its page; nothing while there are none. */
export function PrSessions({ repo, number }: { repo: string; number: number }) {
  usePullsLoad();
  const all = useSessionsOn(repo, number);
  const { shown, rest } = useFirstOf(all);
  if (all.length === 0) return null;
  return (
    <div
      role="group"
      aria-label="Sessions on this pull request"
      className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs"
    >
      <span className="text-muted-foreground">Sessions</span>
      {shown.map((s) => (
        <span key={s.id} className="block max-w-full min-w-0">
          <Mention kind="session" target={s.id} />
        </span>
      ))}
      {rest}
    </div>
  );
}

/** The dialog's host, for the page's lifetime. */
export function ReviewDialog() {
  const start = useSyncExternalStore(shownStart.subscribe, shownStart.get);
  // Switched off, the feature's UI goes: no dialog comes back when it is switched on.
  useEffect(() => {
    hosted = true;
    return () => {
      hosted = false;
      refused.length = 0;
      shownStart.set(null);
    };
  }, []);
  return start ? <Loaded key={keyOf(start.pr)} start={start} /> : null;
}

type Project = { id: string; name: string; hidden?: boolean };

/** What the dialog asks once: whether a session gets the code on disk, and the projects' names. */
function useSetting() {
  const [onDisk, setOnDisk] = useState<boolean | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => {
    let here = true;
    callVerb<{ features: { name: string }[] }>("hub.features", {}).then(
      ({ features }) => here && setOnDisk(features.some((f) => f.name === "workspaces")),
      () => undefined,
    );
    callVerb<{ projects: Project[] }>("projects.list", { includeHidden: true }).then(
      (out) => here && setProjects(out.projects),
      () => undefined,
    );
    return () => {
      here = false;
    };
  }, []);
  return { onDisk, projects };
}

/** The projects on a repo, hidden ones only when no other is. */
function useProjectsOn(repo: string, projects: Project[]): string[] {
  const { ids, items } = useSyncExternalStore(statusStore.subscribe, statusStore.getState);
  const on = ids.filter((id) => items.get(id)?.repo === repo);
  const visible = on.filter((id) => !projects.find((p) => p.id === id)?.hidden);
  return visible.length > 0 ? visible : on;
}

/** A refusal: what went wrong first, git's or GitHub's own words after. */
function Refusal({ error, children }: { error: string; children: ReactNode }) {
  const code = error.includes(CODE_FAILED);
  const why = (code ? error.slice(error.indexOf(CODE_FAILED) + CODE_FAILED.length + 2) : error)
    // A commit as GitHub shows it.
    .replace(/\b([0-9a-f]{7})[0-9a-f]{33}\b/g, "$1");
  return (
    <Alert variant="destructive">
      <AlertTitle>{code ? CODE_FAILED : "The session didn't start"}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2 wrap-anywhere">
        {why.charAt(0).toUpperCase() + why.slice(1)}
        {code && children}
      </AlertDescription>
    </Alert>
  );
}

function Loaded({ start }: { start: Start }) {
  usePullsLoad();
  const { pr, busy, error } = start;
  const { repo, number, pane } = pr;
  const known = usePr(repo, number);
  const read = usePrDetail(repo, number);
  const detail = read.state === "ready" ? read.value.pr : null;
  const { onDisk, projects } = useSetting();
  const candidates = useProjectsOn(repo, projects);
  const [picked, setPicked] = useState<string>();
  const projectId = pr.projectId ?? picked ?? candidates[0];
  const all = useSessionsOn(repo, number);
  const { shown, rest } = useFirstOf(all);
  const [message, setMessage] = useState(start.message);
  // The one to go on with: a review of the PR as it is now. The session that wrote the PR has
  // none of what a review gets, so starting one stays the first choice beside it.
  const current = !!detail && all[0]?.review?.commit === detail.headOid;
  const name = projects.find((p) => p.id === projectId)?.name;
  const begin = (checkout: boolean) =>
    projectId
      ? void startSession(start, { projectId, message, checkout })
      : shownStart.set({ ...start, error: `No project here pushes to ${repo} any more.` });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy) begin(true);
  };
  const title = detail?.title ?? known?.title;
  return (
    <Dialog open onOpenChange={(next) => !next && close()}>
      <DialogContent
        className="flex max-h-5/6 flex-col overflow-hidden"
        // Not autoFocus: it runs before the dialog notes where focus goes back to.
        onOpenAutoFocus={(e) => {
          const box = e.currentTarget as HTMLElement;
          const first = box.querySelector<HTMLElement>(current ? "[data-go-on]" : "textarea");
          if (!first) return;
          e.preventDefault();
          first.focus();
          if (first instanceof HTMLTextAreaElement) first.select();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          giveBack?.();
        }}
      >
        <form onSubmit={submit} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Review #{number} in a session</DialogTitle>
            <DialogDescription className="wrap-anywhere">{title ?? repo}</DialogDescription>
          </DialogHeader>
          {/* The one part that scrolls, with room for its fields' focus rings. */}
          <div className="-m-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-1">
            {all.length > 0 && (
              <section aria-label="Already on this pull request" className="flex flex-col gap-2">
                <h3 className="text-sm font-medium">Already on this pull request</h3>
                <ul className="flex flex-col gap-2">
                  {shown.map((s, i) => {
                    const since = s.review && ago(s.review.startedAt, Date.now());
                    return (
                      <li key={s.id} className="flex min-w-0 items-center gap-2">
                        <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                          {/* The chip opens the session too, and the dialog goes then. */}
                          <span
                            role="presentation"
                            className="block w-full min-w-0 text-sm"
                            onClick={() => {
                              if (shownIn(layoutStore.getState().views, sessionView(s.id))) close();
                            }}
                          >
                            <Mention kind="session" target={s.id} />
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {since ? `Reviewing it, started ${since}` : "Works on its branch"}
                            {s.review && detail && detail.headOid !== s.review.commit && (
                              <span className="text-status-warning"> · new commits since</span>
                            )}
                          </span>
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant={current && i === 0 ? "default" : "outline"}
                          data-go-on={i === 0 ? true : undefined}
                          aria-label={
                            since
                              ? `Open the session reviewing it, started ${since}`
                              : "Open the session on its branch"
                          }
                          onClick={() => openSession(s.id, pane)}
                        >
                          Open
                        </Button>
                      </li>
                    );
                  })}
                </ul>
                {rest && <div>{rest}</div>}
              </section>
            )}
            {!pr.projectId && candidates.length > 1 && (
              <Field>
                <FieldLabel htmlFor="pulls-review-project">Project</FieldLabel>
                <NativeSelect
                  id="pulls-review-project"
                  value={projectId}
                  disabled={!!busy}
                  onChange={(e) => setPicked(e.target.value)}
                >
                  {candidates.map((id) => (
                    <NativeSelectOption key={id} value={id}>
                      {projects.find((p) => p.id === id)?.name ?? id}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}
            <Field>
              <FieldLabel htmlFor="pulls-review-message">
                {all.length > 0 ? "Or start a new one with your message" : "Your message"}
              </FieldLabel>
              <Textarea
                id="pulls-review-message"
                rows={3}
                className="max-h-40"
                value={message}
                readOnly={!!busy}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }}
              />
              <FieldDescription>
                The session runs in {name ?? "your project"} and gets the description, reviews,
                checks and changed files
                {onDisk === true && (
                  <>
                    , plus the code in{" "}
                    <code className="font-mono wrap-anywhere">
                      .claude/worktrees/pr-{number}
                      {detail ? `-${detail.headOid.slice(0, 7)}` : ""}
                    </code>
                    ; dev-hub runs nothing from it
                  </>
                )}
                {onDisk === false &&
                  "; it reads the code from GitHub (with Workspaces on, from files on disk)"}
                . It is told to draft findings in the chat and leave posting to you.
              </FieldDescription>
            </Field>
            {error && (
              <Refusal error={error}>
                <Button type="button" variant="outline" size="sm" onClick={() => begin(false)}>
                  Start without the code
                </Button>
              </Refusal>
            )}
            <p role="status" className="text-sm text-muted-foreground empty:hidden">
              {busy === "code" &&
                onDisk &&
                "Getting the code from GitHub, which can take a minute or two for a large repo. You can hide this and carry on."}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {busy ? "Hide" : "Cancel"}
            </Button>
            <Button type="submit" variant={current ? "outline" : "default"} disabled={!!busy}>
              {busy && <Spinner />}
              {busy
                ? "Starting…"
                : error
                  ? "Try again"
                  : all.length > 0
                    ? "Start a new session"
                    : "Start session"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
