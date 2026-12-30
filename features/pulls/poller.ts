// The engine (pr-state.md 3 to 6): which repo each project pushes to, the index of each
// watched repo's PRs, what matches each ticket and session, and the poll with its rhythm,
// budget and backoff. It reads tickets and sessions through their verbs and events only, and
// pushes what changed: `pulls.pr`, `pulls.matches` and `pulls.repo` (6.4).

import {
  systemClock,
  VerbFailure,
  type Clock,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import {
  GhError,
  realGh,
  realGit,
  signInSource,
  type Budget,
  type Failure,
  type Runner,
} from "./gh.ts";
import {
  ATTENTIONS,
  attentionOf,
  branchMatches,
  byShownOrder,
  keyMatches,
  keyWords,
  wordShaped,
  type PrView,
  type Review,
} from "./match.ts";
import { ask, type TickAnswer } from "./queries.ts";
import { pickRemote, type RemotePick } from "./remote.ts";
import { createStore, type StartedOn, type StoredPr } from "./store.ts";
import { changes, valuesOf } from "./fields.ts";
import type { PrDetail, PrFiles } from "./detail-types.ts";

/** Most tickets one tickets.provide call takes (tickets' own limit). */
const PROVIDE_MAX = 100;

/** Only the provided fields' values of a ticket's fields (`pulls.<name>`), as text. */
const providedOf = (fields: Readonly<Record<string, unknown>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(fields).filter(
      (e): e is [string, string] => e[0].startsWith("pulls.") && typeof e[1] === "string",
    ),
  );

const MINUTE = 60_000;
export const RHYTHM = {
  fast: MINUTE,
  slow: 5 * MINUTE,
  /** Signed out or gh missing: asked again this often. */
  stuck: 10 * MINUTE,
  backoff: [1, 2, 4, 8, 15].map((m) => m * MINUTE),
  remotes: 10 * MINUTE,
  /** Check now runs at most this often per repo. */
  refresh: 10_000,
  /** After a write the repo is read again, at most once this often, writes in between coalesced. */
  soon: 5_000,
  /** The cursor goes back this far for clock skew. */
  skew: 2 * MINUTE,
  /** Sessions active this recently keep their repo watched. */
  active: 24 * 60 * MINUTE,
  /** An open matched PR updated this recently keeps the fast rhythm. */
  recent: 60 * MINUTE,
  /** Below these points left: the slow rhythm, then a stop until the reset. */
  low: 1000,
  floor: 250,
} as const;
const FILL_PAGE = 100;
/** GitHub's most ids in one `nodes(ids:)`. */
const NODES_MAX = 100;
const batches = (ids: string[]) =>
  Array.from({ length: Math.ceil(ids.length / NODES_MAX) }, (_, i) =>
    ids.slice(i * NODES_MAX, (i + 1) * NODES_MAX),
  );
const POLL_PAGE = 50;

export type RepoState = "noRemote" | "notGithub" | "several" | "checking" | "ok" | Failure["kind"];

/** A project's GitHub status (section 4), as pulls.forProject and `pulls.repo` give it. */
export type RepoStatus = {
  projectId: string;
  repo: string | null;
  remote: string | null;
  state: RepoState;
  message: string | null;
  account: string | null;
  accountSource: string | null;
  checkedAt: string | null;
  nextCheckAt: string | null;
  budget: { remaining: number; resetAt: string } | null;
  watched: boolean;
  indexed: boolean;
};

/** A project as projects.list and its events give it. */
type ProjectInfo = {
  id: string;
  path: string;
  name?: string;
  hidden?: boolean;
  addedAt?: string;
};

/** A PR that needs the person, with the ticket of its project that shows it (pr-attention.md 3). */
export type NeedsYouPr = PrView & { ticket: { id: string; key: string } | null };
/** pulls.needsYou's list: per project not hidden, oldest first, its PRs that need the person. */
export type NeedsYouList = { id: string; name: string; prs: NeedsYouPr[] }[];

type Ticket = {
  id: string;
  projectId: string;
  key: string;
  category: "open" | "done";
  /** The values of the fields pulls provides, as the ticket holds them (provided-fields.md 4). */
  fields: Record<string, string>;
};
type Session = {
  id: string;
  projectId: string;
  gitBranch: string | null;
  live: boolean;
  updatedAt: string;
};

type Runtime = {
  repo: string;
  prs: Map<number, StoredPr>;
  /** Key-shaped words of heads and titles → PR numbers. */
  words: Map<string, Set<number>>;
  heads: Map<string, Set<number>>;
  defaultBranch: string | null;
  state: "checking" | "ok" | Failure["kind"];
  detail: string | null;
  account: string | null;
  accountSource: string | null;
  budget: Budget | null;
  checkedAt: number | null;
  attemptedAt: number | null;
  refreshedAt: number | null;
  failures: number;
  waitUntil: number | null;
  timer: unknown;
  nextAt: number | null;
  queue: Promise<void>;
  /** A poll asked for after a write, not yet queued; and when the last one was queued. */
  soonTimer: unknown;
  soonAt: number | null;
  /** During a poll: what it will emit at its end, PRs first. */
  held: { prs: Set<number>; matches: PullsEvent[] } | null;
};

type Match = { repo: string; numbers: number[] };

export type PullsEvent =
  | { type: "pulls.pr"; pr: PrView }
  | {
      type: "pulls.matches";
      on: "ticket" | "session";
      id: string;
      /** The project of the ticket or session; null once that is gone. */
      projectId: string | null;
      repo: string | null;
      prs: number[];
      /** On a session started on its PR (pr-session.md 5). */
      review?: Review | null;
    }
  | { type: "pulls.repo"; status: RepoStatus }
  | { type: "pulls.needsYou"; projects: NeedsYouList };

/** A repo's open PRs counted; `checksUnread`: those whose checks dev-hub hasn't read. */
export type PrCounts = { open: number; draft: number; failing: number; checksUnread: number };

/** What pulls.merged answers for one project. */
export type MergedIn = {
  repo: string | null;
  indexed: boolean;
  current: boolean;
  readTo: string | null;
  prs: { number: number; title: string; url: string; mergedAt: string }[];
};

/** How a stored PR shows (5.2). */
export function viewOf(pr: StoredPr): PrView {
  const state =
    pr.state === "MERGED"
      ? "merged"
      : pr.state === "CLOSED"
        ? "closed"
        : pr.draft
          ? "draft"
          : "open";
  const d = pr.detail;
  return {
    repo: pr.repo,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state,
    headBranch: pr.head,
    baseBranch: pr.base,
    author: pr.author,
    updatedAt: pr.updatedAt,
    mergedAt: pr.mergedAt,
    closedAt: pr.closedAt,
    checks: d ? { state: d.checks, failing: d.failing, running: d.running, total: d.total } : null,
    review: d ? d.review : null,
    attention: attentionOf({
      state,
      mine: pr.mine,
      asked: pr.asked,
      checks: d?.checks ?? null,
      review: d?.review ?? null,
    }),
  };
}

/** Control characters, newlines included: a ticket's title is one line. */
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;

const clockTime = (ms: number) => new Date(ms).toTimeString().slice(0, 5);

export function createPoller(options: { gh?: Runner; git?: Runner; clock?: Clock } = {}) {
  const gh = options.gh ?? realGh;
  const git = options.git ?? realGit;
  const clock = options.clock ?? systemClock;
  let running = false;
  let base: VerbContext | undefined;
  let remotesTimer: unknown;
  const projects = new Map<
    string,
    { path: string; pick: RemotePick | null; name: string; hidden: boolean; addedAt: string }
  >();
  const runtimes = new Map<string, Runtime>();
  const sessions = new Map<string, Session>();
  /** Null while tickets isn't running: then only sessions are matched (6.5). */
  let tickets: Map<string, Ticket> | null = null;
  const matches = { ticket: new Map<string, Match>(), session: new Map<string, Match>() };
  const lastStatus = new Map<string, string>();
  /** Tickets made from a PR (pulls.makeTicket): ticket id → its linked PRs (pr-attention.md 4). */
  const links = new Map<string, { repo: string; number: number }[]>();
  /** The sessions started on a PR (pulls.startSession), by id. */
  const started = new Map<string, StartedOn>();
  const reviewOf = (sessionId: string): Review | null => {
    const on = started.get(sessionId);
    return on ? { commit: on.commit, startedAt: on.startedAt } : null;
  };
  /** pulls.needsYou's list as last sent, as JSON. */
  let lastNeedsYou = "[]";
  let needsYouDue = false;
  /** Make a ticket calls under way, per `project:repo#number`. */
  const makingTickets = new Set<string>();
  /**
   * pulls.pullRequest's and pulls.pullRequestFiles' copies, per `repo#number`, with when GitHub
   * was read and the polled version it was read at (ticket-page.md 6.1, 7).
   */
  const prDetails = new Map<string, Copy<PrDetail>>();
  const prFiles = new Map<string, Copy<PrFiles>>();
  /** Reading the remotes at start; ticks wait for it. */
  let ready: Promise<void> = Promise.resolve();

  const ctx = () => {
    if (!base || !running) throw new VerbFailure("the pulls feature isn't running");
    return base;
  };
  const emit = (event: PullsEvent) => {
    base?.emit(event as unknown as HubEvent);
    if (event.type === "pulls.pr" || event.type === "pulls.matches") needsYouMayChange();
    // A ticket's match or one of its PRs changed: its provided fields may read differently.
    if (event.type === "pulls.matches" && event.on === "ticket") fieldsMayChange([event.id]);
    if (event.type === "pulls.pr") {
      const { repo, number } = event.pr;
      fieldsMayChange(
        [...matches.ticket]
          .filter(([, m]) => m.repo === repo && m.numbers.includes(number))
          .map(([id]) => id),
      );
    }
  };
  const call = async <T>(name: string, input: unknown) => (await ctx().call!(name, input)) as T;
  const store = () => createStore(ctx().db);

  const repoOf = (projectId: string): string | null => {
    const pick = projects.get(projectId)?.pick;
    return pick?.kind === "repo" ? pick.repo : null;
  };
  const projectsOn = (repo: string) => [...projects.keys()].filter((id) => repoOf(id) === repo);

  function unindex(rt: Runtime, number: number) {
    const old = rt.prs.get(number);
    if (!old) return;
    for (const w of keyWords(`${old.head} ${old.title}`)) rt.words.get(w)?.delete(number);
    rt.heads.get(old.head)?.delete(number);
    rt.prs.delete(number);
  }

  function index(rt: Runtime, pr: StoredPr) {
    unindex(rt, pr.number);
    rt.prs.set(pr.number, pr);
    for (const w of keyWords(`${pr.head} ${pr.title}`)) {
      let set = rt.words.get(w);
      if (!set) rt.words.set(w, (set = new Set()));
      set.add(pr.number);
    }
    let set = rt.heads.get(pr.head);
    if (!set) rt.heads.set(pr.head, (set = new Set()));
    set.add(pr.number);
  }

  function runtimeOf(repo: string): Runtime {
    let rt = runtimes.get(repo);
    if (!rt) {
      rt = {
        repo,
        prs: new Map(),
        words: new Map(),
        heads: new Map(),
        defaultBranch: store().repo(repo).defaultBranch,
        state: "checking",
        detail: null,
        account: null,
        accountSource: null,
        budget: null,
        checkedAt: null,
        attemptedAt: null,
        refreshedAt: null,
        failures: 0,
        waitUntil: null,
        timer: undefined,
        nextAt: null,
        queue: Promise.resolve(),
        soonTimer: undefined,
        soonAt: null,
        held: null,
      };
      runtimes.set(repo, rt);
      for (const pr of store().prs(repo)) index(rt, pr);
    }
    return rt;
  }

  // --- Matching (5.1) ---

  function shown(rt: Runtime, numbers: Iterable<number>): number[] {
    return [...numbers]
      .map((n) => rt.prs.get(n))
      .filter((pr): pr is StoredPr => !!pr)
      .map(viewOf)
      .sort(byShownOrder)
      .map((pr) => pr.number);
  }

  function ticketPrs(t: Ticket): Match | null {
    const repo = repoOf(t.projectId);
    if (!repo) return null;
    const rt = runtimeOf(repo);
    const candidates = wordShaped(t.key)
      ? [...(rt.words.get(t.key.toLowerCase()) ?? [])].map((n) => rt.prs.get(n)!)
      : [...rt.prs.values()];
    // And the PRs linked to it by Make a ticket (pr-attention.md 4).
    const linked = (links.get(t.id) ?? [])
      .filter((l) => l.repo === repo && rt.prs.has(l.number))
      .map((l) => l.number);
    return {
      repo,
      numbers: shown(
        rt,
        new Set([
          ...candidates.filter((pr) => keyMatches(t.key, pr)).map((pr) => pr.number),
          ...linked,
        ]),
      ),
    };
  }

  // --- What needs the person (pr-attention.md 3) ---

  /** The projects not hidden, oldest first. */
  const visibleProjects = () =>
    [...projects]
      .filter(([, p]) => !p.hidden)
      .sort(([a, x], [b, y]) => x.addedAt.localeCompare(y.addedAt) || a.localeCompare(b));

  /** The tickets of the project that show this PR. */
  const ticketsShowing = (projectId: string, repo: string, number: number) =>
    [...matches.ticket].flatMap(([id, m]) => {
      const t = tickets?.get(id);
      return t?.projectId === projectId && m.repo === repo && m.numbers.includes(number)
        ? [{ id: t.id, key: t.key }]
        : [];
    });
  /** The first of them, or null. */
  const ticketShowing = (projectId: string, repo: string, number: number) =>
    ticketsShowing(projectId, repo, number)[0] ?? null;

  /**
   * Every PR that needs the person, per project not hidden: a PR on a repo two projects share
   * is listed once, under the first whose ticket shows it, else the first project.
   */
  function needsYou(): NeedsYouList {
    const placed = new Map<string, { projectId: string; pr: NeedsYouPr }>();
    for (const [projectId] of visibleProjects()) {
      const repo = repoOf(projectId);
      const rt = repo ? runtimes.get(repo) : undefined;
      if (!repo || !rt) continue;
      for (const n of needing(rt)) {
        const key = `${repo}#${n}`;
        const ticket = ticketShowing(projectId, repo, n);
        const held = placed.get(key);
        if (held && (held.pr.ticket || !ticket)) continue;
        placed.set(key, { projectId, pr: { ...viewOf(rt.prs.get(n)!), ticket } });
      }
    }
    const rank = (pr: NeedsYouPr) => ATTENTIONS.indexOf(pr.attention);
    return visibleProjects().flatMap(([id, p]) => {
      const prs = [...placed.values()]
        .filter((x) => x.projectId === id)
        .map((x) => x.pr)
        .sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt));
      return prs.length > 0 ? [{ id, name: p.name, prs }] : [];
    });
  }

  /** The list may read differently: worked out after this step's events, sent when it does. */
  function needsYouMayChange() {
    if (needsYouDue || !running) return;
    needsYouDue = true;
    queueMicrotask(() => {
      needsYouDue = false;
      if (!running) return;
      const list = needsYou();
      const json = JSON.stringify(list);
      if (json === lastNeedsYou) return;
      lastNeedsYou = json;
      emit({ type: "pulls.needsYou", projects: list });
    });
  }

  // --- PRs no ticket shows (pr-attention.md 4) ---

  /** The project's open PRs no ticket of it shows, newest first, at most 100. */
  function unmatched(projectId: string): PrView[] {
    const repo = repoOf(projectId);
    const rt = repo ? runtimeOf(repo) : undefined;
    if (!repo || !rt) return [];
    const shownOnTicket = new Set<number>();
    for (const [id, m] of matches.ticket) {
      if (m.repo === repo && tickets?.get(id)?.projectId === projectId)
        m.numbers.forEach((n) => shownOnTicket.add(n));
    }
    return [...rt.prs.values()]
      .filter((pr) => pr.state === "OPEN" && !shownOnTicket.has(pr.number))
      .map(viewOf)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 100);
  }

  function sessionPrs(s: Session): Match | null {
    const repo = repoOf(s.projectId);
    // Started on a PR, it is on that one alone: its branch is the project folder's.
    const on = started.get(s.id);
    if (on) {
      // Its PR may be newer than the last poll: the number stands, and the PR follows.
      return repo === on.repo ? { repo, numbers: [on.number] } : null;
    }
    if (!repo || !s.gitBranch) return null;
    const rt = runtimeOf(repo);
    const candidates = [...(rt.heads.get(s.gitBranch) ?? [])].map((n) => rt.prs.get(n)!);
    return {
      repo,
      numbers: shown(
        rt,
        candidates
          .filter((pr) => branchMatches(s.gitBranch, rt.defaultBranch, pr))
          .map((pr) => pr.number),
      ),
    };
  }

  const sameMatch = (a: Match | undefined, b: Match | null) =>
    (a?.repo ?? null) === (b?.repo ?? null) &&
    (a?.numbers ?? []).join() === (b?.numbers ?? []).join();

  /** Works out one ticket's or session's PRs again; emits when they changed, or `anyway`. */
  function rematch(on: "ticket" | "session", id: string, next: Match | null, anyway = false) {
    const map = matches[on];
    const before = map.get(id);
    if (sameMatch(before, next) && !anyway) return;
    if (next && next.numbers.length > 0) map.set(id, next);
    else map.delete(id);
    const event: PullsEvent = {
      type: "pulls.matches",
      on,
      id,
      projectId: (on === "ticket" ? tickets?.get(id) : sessions.get(id))?.projectId ?? null,
      repo: next?.repo ?? null,
      prs: next?.numbers ?? [],
      ...(on === "session" ? { review: reviewOf(id) } : {}),
    };
    const repo = next?.repo ?? before?.repo;
    // A poll of the repo is under way: it sends this with the PRs it read, once.
    const held = repo ? runtimes.get(repo)?.held : null;
    const fresh = next
      ? next.numbers.filter((n) => !(before?.repo === next.repo && before.numbers.includes(n)))
      : [];
    if (held) {
      fresh.forEach((n) => held.prs.add(n));
      held.matches.push(event);
      return;
    }
    // A PR newly shown goes first, so the browser has it when the list names it.
    const rt = next ? runtimeOf(next.repo) : null;
    for (const n of fresh) {
      const pr = rt!.prs.get(n);
      if (pr) emit({ type: "pulls.pr", pr: viewOf(pr) });
    }
    emit(event);
    // Its checks are read on the next poll, which the new match may bring closer.
    if (rt && fresh.length > 0 && running) schedule(rt);
  }

  function rematchProject(projectId: string) {
    for (const t of tickets?.values() ?? [])
      if (t.projectId === projectId) rematch("ticket", t.id, ticketPrs(t));
    for (const s of sessions.values())
      if (s.projectId === projectId) rematch("session", s.id, sessionPrs(s));
  }
  const rematchRepo = (repo: string) => projectsOn(repo).forEach(rematchProject);

  /**
   * The PR numbers something shows on this repo, of those still indexed (one forgotten mid-poll
   * leaves its matches until the poll's rematch).
   */
  function matched(repo: string): Set<number> {
    const prs = runtimes.get(repo)?.prs;
    const out = new Set<number>();
    for (const map of [matches.ticket, matches.session]) {
      for (const m of map.values()) {
        if (m.repo === repo) m.numbers.forEach((n) => prs?.has(n) && out.add(n));
      }
    }
    return out;
  }

  /** The numbers of the repo's PRs that need the person (pr-attention.md 1). */
  function needing(rt: Runtime): Set<number> {
    const out = new Set<number>();
    for (const pr of rt.prs.values()) {
      if ((pr.mine || pr.asked) && viewOf(pr).attention !== "none") out.add(pr.number);
    }
    return out;
  }

  /**
   * Matched PRs to read by id (6.2): open ones, running checks, and any not read in its state.
   * With `flagged` (the viewer's searches left out this tick), the open PRs that are the
   * viewer's or asked of them too, so who must act on them stays true (pr-attention.md 1.1).
   */
  function detailTargets(rt: Runtime, flagged = false): StoredPr[] {
    const numbers = matched(rt.repo);
    if (flagged) {
      for (const pr of rt.prs.values())
        if ((pr.mine || pr.asked) && pr.state === "OPEN") numbers.add(pr.number);
    }
    return [...numbers].map((n) => rt.prs.get(n)!).filter(needsRead);
  }

  /**
   * Whether a matched PR is read by id: open ones, running checks, and one that changed
   * state since it was read. A PR already closed or merged when first matched isn't: its
   * line shows no checks or review.
   */
  function needsRead(pr: StoredPr): boolean {
    if (!pr.detail) return pr.state === "OPEN";
    return (
      pr.detail.readState !== pr.state || pr.state === "OPEN" || pr.detail.checks === "running"
    );
  }

  // --- Provided fields (provided-fields.md 4) ---

  /** Tickets whose provided fields may differ from what they hold, written soon. */
  const fieldsDue = new Set<string>();
  /** Tickets whose write failed: tried again after the next poll of any repo. */
  const fieldsFailed = new Set<string>();
  let writingFields = false;

  function fieldsMayChange(ids: Iterable<string>) {
    if (!tickets || !running) return;
    for (const id of ids) fieldsDue.add(id);
    if (fieldsDue.size === 0 || writingFields) return;
    writingFields = true;
    void (async () => {
      try {
        // After the events of this step, so one write carries all their changes.
        await Promise.resolve();
        while (fieldsDue.size > 0 && running && tickets && ctx().verb?.("tickets.provide")) {
          const due = [...fieldsDue];
          fieldsDue.clear();
          await writeFields(due);
        }
        fieldsDue.clear();
      } finally {
        // Cleared before the last await settles, so a change heard now starts a new writer.
        writingFields = false;
      }
    })().catch((error: unknown) =>
      console.error("pulls: writing tickets' PR fields failed", error),
    );
  }

  type Write = { ticketId: string; values: Record<string, string | null> };

  /** Writes what differs of each ticket's values, per project, through tickets.provide. */
  async function writeFields(ids: string[]) {
    const byProject = new Map<string, Write[]>();
    for (const id of ids) {
      const t = tickets?.get(id);
      if (!t) continue;
      const m = matches.ticket.get(id);
      const rt = m ? runtimes.get(m.repo) : undefined;
      const prs = (m?.numbers ?? []).flatMap((n) => {
        const pr = rt?.prs.get(n);
        return pr ? [viewOf(pr)] : [];
      });
      const values = changes(valuesOf(prs), t.fields);
      if (Object.keys(values).length === 0) continue;
      const list = byProject.get(t.projectId) ?? [];
      list.push({ ticketId: id, values });
      byProject.set(t.projectId, list);
    }
    for (const [projectId, list] of byProject) {
      for (let i = 0; i < list.length; i += PROVIDE_MAX) {
        const chunk = list.slice(i, i + PROVIDE_MAX);
        try {
          await provideChunk(projectId, chunk);
        } catch {
          // One ticket may spoil a chunk (deleted meanwhile): each on its own, then.
          for (const one of chunk) {
            try {
              await provideChunk(projectId, [one]);
            } catch (error) {
              fieldsFailed.add(one.ticketId);
              console.error(`pulls: writing ticket ${one.ticketId}'s PR fields failed`, error);
            }
          }
        }
      }
    }
  }

  async function provideChunk(projectId: string, chunk: Write[]) {
    await call("tickets.provide", { projectId, tickets: chunk });
    // Held now, so a change heard before tickets' event isn't written twice.
    for (const { ticketId, values } of chunk) {
      const t = tickets?.get(ticketId);
      if (t) t.fields = providedOf({ ...t.fields, ...values });
    }
  }

  /** After a poll: the writes that failed are tried again. */
  function retryFields() {
    if (fieldsFailed.size === 0) return;
    const ids = [...fieldsFailed];
    fieldsFailed.clear();
    fieldsMayChange(ids);
  }

  // --- Rhythm (6.3) ---

  function watched(repo: string): boolean {
    const ids = new Set(projectsOn(repo));
    const now = clock.now();
    for (const t of tickets?.values() ?? [])
      if (ids.has(t.projectId) && t.category === "open") return true;
    for (const s of sessions.values()) {
      if (ids.has(s.projectId) && (s.live || now - Date.parse(s.updatedAt) < RHYTHM.active))
        return true;
    }
    return false;
  }

  function busy(rt: Runtime): boolean {
    const now = clock.now();
    for (const n of matched(rt.repo)) {
      const pr = rt.prs.get(n)!;
      // Newly matched and not read yet: its checks come with the next poll, a minute away.
      if (needsRead(pr) && (!pr.detail || pr.detail.readState !== pr.state)) return true;
      if (pr.detail?.checks === "running") return true;
      if (pr.state === "OPEN" && now - Date.parse(pr.updatedAt) < RHYTHM.recent) return true;
    }
    return false;
  }

  /** How long after the last attempt the next poll runs. */
  function delay(rt: Runtime): number {
    const now = clock.now();
    if (rt.state === "missing" || rt.state === "signedOut") return RHYTHM.stuck;
    if (rt.waitUntil !== null && rt.waitUntil > now) return rt.waitUntil - (rt.attemptedAt ?? now);
    if (rt.failures > 0) return RHYTHM.backoff[Math.min(rt.failures, RHYTHM.backoff.length) - 1]!;
    if (rt.budget && rt.budget.remaining < RHYTHM.low) return RHYTHM.slow;
    return busy(rt) ? RHYTHM.fast : RHYTHM.slow;
  }

  function schedule(rt: Runtime) {
    if (rt.timer !== undefined) clock.clearTimer(rt.timer);
    rt.timer = undefined;
    rt.nextAt = null;
    if (!running || projectsOn(rt.repo).length === 0 || !watched(rt.repo)) return publish(rt.repo);
    const at = rt.attemptedAt === null ? clock.now() : rt.attemptedAt + delay(rt);
    rt.nextAt = Math.max(at, clock.now());
    rt.timer = clock.setTimer(() => {
      rt.timer = undefined;
      enqueue(rt).catch((error: unknown) =>
        console.error(`pulls: polling ${rt.repo} failed`, error),
      );
    }, rt.nextAt - clock.now());
    publish(rt.repo);
  }

  /** Schedules a repo that has no poll coming (it just became watched). */
  function wake(projectId: string) {
    const repo = repoOf(projectId);
    if (!repo || !running) return;
    const rt = runtimeOf(repo);
    if (rt.timer === undefined) schedule(rt);
  }

  // --- The poll (6.2) ---

  function enqueue(rt: Runtime): Promise<void> {
    const next = rt.queue.then(() => tick(rt));
    rt.queue = next.catch(() => {});
    return next;
  }

  /** Stores an answer; gives the PRs whose shown fields changed. */
  function apply(rt: Runtime, answer: TickAnswer): Set<number> {
    const s = store();
    const changed = new Set<number>();
    const before = (n: number) => {
      const pr = rt.prs.get(n);
      return pr ? JSON.stringify(viewOf(pr)) : null;
    };
    const put = (pr: StoredPr) => {
      const old = before(pr.number);
      index(rt, pr);
      if (old !== JSON.stringify(viewOf(pr))) changed.add(pr.number);
    };
    const flags = (n: number) => {
      const old = rt.prs.get(n);
      return { mine: old?.mine ?? false, asked: old?.asked ?? false };
    };
    for (const light of answer.prs) {
      s.saveLight(rt.repo, light);
      put({
        ...light,
        repo: rt.repo,
        detail: rt.prs.get(light.number)?.detail ?? null,
        ...flags(light.number),
      });
    }
    for (const { pr: light, detail } of answer.details) {
      s.saveLight(rt.repo, light);
      s.saveDetail(rt.repo, light.number, detail);
      put({ ...light, repo: rt.repo, detail, ...flags(light.number) });
    }
    // The viewer's searches answered (pr-attention.md 1.1): they replace every PR's flags.
    if (answer.viewer) {
      const mine = new Set(answer.viewer.mine);
      const asked = new Set(answer.viewer.asked);
      s.saveViewer(rt.repo, [...mine], [...asked]);
      // Found first, then stored: put re-indexes, which must not happen mid-iteration.
      const flipped = [];
      for (const pr of rt.prs.values()) {
        const next = { mine: mine.has(pr.number), asked: asked.has(pr.number) };
        if (pr.mine !== next.mine || pr.asked !== next.asked) flipped.push({ ...pr, ...next });
      }
      flipped.forEach(put);
    }
    // A PR GitHub no longer resolves (deleted) is forgotten, so it isn't asked for on every
    // poll; the rematch after the poll takes it off its tickets and sessions. Listed again
    // later, it comes back.
    for (const id of answer.gone) {
      const pr = [...rt.prs.values()].find((p) => p.nodeId === id);
      if (!pr) continue;
      s.remove(rt.repo, pr.number);
      unindex(rt, pr.number);
      changed.delete(pr.number);
    }
    if (answer.budget) rt.budget = answer.budget;
    return changed;
  }

  /**
   * gh's account changed since the last answer: the old one's flags no longer hold. Without
   * this tick's searches they are cleared (pr-attention.md 1.1) until the next ones read them.
   */
  const switched = (rt: Runtime, answer: TickAnswer) =>
    rt.account !== null && rt.account !== answer.login;

  async function noteAccount(rt: Runtime, login: string) {
    if (rt.account === login) return;
    rt.account = login;
    // The account changed: say where gh's sign-in comes from (decision 8).
    rt.accountSource = await signInSource(gh);
  }

  async function tick(rt: Runtime): Promise<void> {
    await ready;
    if (!running || projectsOn(rt.repo).length === 0) return;
    const s = store();
    const row = s.repo(rt.repo);
    const changed = new Set<number>();
    const read = new Set<number>();
    const take = (answer: TickAnswer) => {
      for (const n of apply(rt, answer)) changed.add(n);
      for (const d of answer.details) read.add(d.pr.number);
    };
    rt.attemptedAt = clock.now();
    // The viewer's searches ride on this tick's first query, unless the budget runs low
    // (pr-attention.md 1.1): then the flags stay as last read.
    let viewer = !(rt.budget && rt.budget.remaining < RHYTHM.low);
    const needed = needing(rt);
    const held: NonNullable<Runtime["held"]> = { prs: changed, matches: [] };
    rt.held = held;
    try {
      if (!row.filled) {
        // The first fill (6.1): every PR once, a page at a time, resumable after a restart.
        for (;;) {
          const answer = await ask(
            gh,
            rt.repo,
            { list: { first: FILL_PAGE, after: row.fillAfter }, ids: [], viewer },
            clock.now(),
          );
          viewer = false;
          if (!answer.viewer && switched(rt, answer)) answer.viewer = { mine: [], asked: [] };
          await noteAccount(rt, answer.login);
          take(answer);
          if (row.fillAfter === null) row.cursor = answer.prs[0]?.updatedAt ?? row.cursor;
          row.defaultBranch = answer.defaultBranch;
          row.fillAfter = answer.endCursor;
          row.filled = !answer.hasNextPage;
          s.saveRepo(rt.repo, row);
          rt.defaultBranch = row.defaultBranch;
          if (row.filled || !running) break;
        }
      } else {
        const [ids = [], ...more] = batches(detailTargets(rt, !viewer).map((pr) => pr.nodeId));
        let answer = await ask(
          gh,
          rt.repo,
          { list: { first: POLL_PAGE, after: null }, ids, viewer },
          clock.now(),
        );
        for (const batch of more) take(await ask(gh, rt.repo, { ids: batch }, clock.now()));
        if (!answer.viewer && switched(rt, answer)) answer.viewer = { mine: [], asked: [] };
        await noteAccount(rt, answer.login);
        take(answer);
        const cutoff = row.cursor
          ? new Date(Date.parse(row.cursor) - RHYTHM.skew).toISOString()
          : "";
        let newest = row.cursor ?? "";
        for (;;) {
          for (const pr of answer.prs) if (pr.updatedAt > newest) newest = pr.updatedAt;
          const last = answer.prs.at(-1);
          if (!answer.hasNextPage || !last || last.updatedAt < cutoff || !running) break;
          answer = await ask(
            gh,
            rt.repo,
            { list: { first: POLL_PAGE, after: answer.endCursor }, ids: [] },
            clock.now(),
          );
          take(answer);
        }
        row.cursor = newest || null;
        row.defaultBranch = answer.defaultBranch ?? row.defaultBranch;
        s.saveRepo(rt.repo, row);
        rt.defaultBranch = row.defaultBranch;
      }
      rematchRepo(rt.repo);
      // PRs newly matched by this answer (new PRs, a first fill) are read at once.
      const unread = detailTargets(rt).filter(
        (pr) => !read.has(pr.number) && (!pr.detail || pr.detail.readState !== pr.state),
      );
      if (unread.length > 0 && running) {
        for (const batch of batches(unread.map((pr) => pr.nodeId))) {
          take(await ask(gh, rt.repo, { ids: batch }, clock.now()));
        }
        rematchRepo(rt.repo);
      }
      rt.state = "ok";
      rt.detail = null;
      rt.failures = 0;
      rt.waitUntil = null;
      rt.checkedAt = clock.now();
      if (rt.budget && rt.budget.remaining < RHYTHM.floor) {
        rt.state = "rateLimited";
        rt.waitUntil = rt.budget.resetAt;
      }
    } catch (error) {
      if (!(error instanceof GhError)) throw error;
      const f = error.failure;
      rt.state = f.kind;
      rt.detail = f.kind === "network" ? f.detail : null;
      rt.waitUntil = f.kind === "rateLimited" ? f.until : null;
      rt.failures = f.kind === "rateLimited" ? 0 : rt.failures + 1;
      if (f.kind === "noAccess" && f.login) await noteAccount(rt, f.login);
      // A call failed: say where gh's sign-in comes from (section 4), on the first failure.
      else if (f.kind !== "network" && f.kind !== "missing" && rt.failures <= 1) {
        rt.accountSource = await signInSource(gh);
      }
    } finally {
      rt.held = null;
      const matchedNow = matched(rt.repo);
      // Matched PRs, and those that need the person now or did (pr-attention.md 1.1).
      const shownNow = new Set([...matchedNow, ...needed, ...needing(rt)]);
      for (const n of held.prs) {
        const pr = rt.prs.get(n);
        if (pr && shownNow.has(n)) emit({ type: "pulls.pr", pr: viewOf(pr) });
      }
      for (const event of held.matches) emit(event);
      retryFields();
      if (running) schedule(rt);
    }
  }

  // --- Status (section 4) ---

  function message(projectId: string, rt: Runtime | null): string | null {
    const pick = projects.get(projectId)?.pick;
    if (!pick || pick.kind === "noRemote") return "No GitHub remote in this folder.";
    if (pick.kind === "notGithub") return "This folder's remote isn't on github.com.";
    if (pick.kind === "several") {
      return `Several GitHub remotes (${pick.remotes.join(", ")}); run \`gh repo set-default\` in the folder.`;
    }
    if (!rt) return null;
    return words(pick.repo, rt, rt.state, rt.waitUntil, rt.detail);
  }

  /** What to tell the person about a state of the repo's GitHub (section 4's table). */
  function words(
    repo: string,
    rt: Runtime,
    state: Runtime["state"],
    until: number | null,
    detail: string | null,
  ): string | null {
    const [owner] = repo.split("/");
    const who = rt.account || "the signed-in account";
    switch (state) {
      case "missing":
        return "GitHub CLI isn't installed. Install it (`brew install gh`), then `gh auth login`.";
      case "signedOut":
        return "gh isn't signed in. Run `gh auth login` in a terminal.";
      case "noAccess":
        return `gh's account ${who} can't read ${repo}.`;
      case "sso":
        return `${owner}'s organisation needs this token authorised for SSO: \`gh auth refresh\`.`;
      case "rateLimited":
        return `GitHub's limit for ${who} is used up; checking again at ${clockTime(until ?? clock.now())}.`;
      case "network":
        return `GitHub couldn't be read${detail ? ` (${detail})` : ""}; the last known state stays.`;
      default:
        return null;
    }
  }

  function status(projectId: string): RepoStatus {
    const pick = projects.get(projectId)?.pick ?? null;
    const repo = pick?.kind === "repo" ? pick.repo : null;
    const rt = repo ? runtimeOf(repo) : null;
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    return {
      projectId,
      repo,
      remote: pick?.kind === "repo" ? pick.remote : null,
      state: rt
        ? rt.state
        : pick?.kind === "notGithub" || pick?.kind === "several"
          ? pick.kind
          : "noRemote",
      message: message(projectId, rt),
      account: rt?.account || null,
      accountSource: rt?.accountSource ?? null,
      checkedAt: iso(rt?.checkedAt ?? null),
      nextCheckAt: iso(rt?.nextAt ?? null),
      budget: rt?.budget
        ? { remaining: rt.budget.remaining, resetAt: new Date(rt.budget.resetAt).toISOString() }
        : null,
      watched: repo ? watched(repo) : false,
      indexed: repo ? createStore(ctx().db).repo(repo).filled : false,
    };
  }

  /** Emits `pulls.repo` for each of the repo's projects whose status changed. */
  function publish(repo: string) {
    for (const id of projectsOn(repo)) publishProject(id);
  }
  function publishProject(projectId: string) {
    if (!running) return;
    const next = status(projectId);
    const key = JSON.stringify(next);
    if (lastStatus.get(projectId) === key) return;
    lastStatus.set(projectId, key);
    emit({ type: "pulls.repo", status: next });
  }

  function views(match: Match | null): PrView[] {
    if (!match) return [];
    const rt = runtimeOf(match.repo);
    return match.numbers.flatMap((n) => {
      const pr = rt.prs.get(n);
      return pr ? [viewOf(pr)] : [];
    });
  }

  // --- Projects, tickets and sessions (6.5) ---

  async function readProject(project: ProjectInfo) {
    const { id, path } = project;
    const pick = await pickRemote(git, path);
    if (!running) return;
    const before = repoOf(id);
    projects.set(id, {
      path,
      pick,
      name: project.name ?? path,
      hidden: project.hidden ?? false,
      addedAt: project.addedAt ?? "",
    });
    needsYouMayChange();
    const after = repoOf(id);
    if (before !== after) {
      rematchProject(id);
      if (before) schedule(runtimeOf(before));
      if (after) schedule(runtimeOf(after));
    }
    publishProject(id);
  }

  async function readProjects() {
    const { projects: list } = await call<{ projects: ProjectInfo[] }>("projects.list", {
      includeHidden: true,
    });
    await Promise.all(list.map(readProject));
  }

  const ticketOf = (t: Omit<Ticket, "fields"> & { fields?: Record<string, unknown> }): Ticket => ({
    id: t.id,
    projectId: t.projectId,
    key: t.key,
    category: t.category,
    fields: providedOf(t.fields ?? {}),
  });
  const sessionOf = (s: Session): Session => ({
    id: s.id,
    projectId: s.projectId,
    gitBranch: s.gitBranch ?? null,
    live: s.live ?? false,
    updatedAt: s.updatedAt,
  });

  async function loadTickets() {
    if (!ctx().verb?.("tickets.list")) return;
    const next = new Map<string, Ticket>();
    for (const projectId of projects.keys()) {
      const { tickets: list } = await call<{ tickets: Ticket[] }>("tickets.list", {
        projectId,
        category: "all",
      });
      for (const t of list) next.set(t.id, ticketOf(t));
    }
    tickets = next;
    // Links of tickets removed while pulls was off go now.
    for (const id of links.keys()) {
      if (!next.has(id)) {
        links.delete(id);
        store().unlink(id);
      }
    }
    for (const t of tickets.values()) rematch("ticket", t.id, ticketPrs(t));
    // Values left from before (a PR gone while pulls was off) are put right.
    fieldsMayChange(tickets.keys());
  }

  async function loadSessions() {
    if (!ctx().verb?.("sessions.list")) return;
    const known = [...started.keys()];
    const { sessions: list } = await call<{ sessions: Session[] }>("sessions.list", {});
    for (const s of list) sessions.set(s.id, sessionOf(s));
    // Sessions removed while pulls was off go now.
    const listed = new Set(list.map((s) => s.id));
    for (const id of known) {
      if (!listed.has(id) && !sessions.has(id) && started.delete(id)) store().removeSession(id);
    }
    for (const s of sessions.values()) rematch("session", s.id, sessionPrs(s));
  }

  function rescheduleRemotes() {
    if (!running) return;
    remotesTimer = clock.setTimer(() => {
      void readProjects()
        .catch((error: unknown) =>
          console.error("pulls: reading the projects' remotes failed", error),
        )
        .finally(rescheduleRemotes);
    }, RHYTHM.remotes);
  }

  async function hearOne(event: HubEvent) {
    const e = event as Record<string, any>;
    switch (event.type) {
      case "projects.added":
      case "projects.updated":
        return readProject(e.project);
      case "projects.removed": {
        const repo = repoOf(e.id);
        projects.delete(e.id);
        lastStatus.delete(e.id);
        for (const on of ["ticket", "session"] as const) {
          for (const id of matches[on].keys()) {
            const owner = on === "ticket" ? tickets?.get(id) : sessions.get(id);
            if (owner?.projectId === e.id) rematch(on, id, null);
          }
        }
        if (repo) schedule(runtimeOf(repo));
        return;
      }
      case "sessions.upserted": {
        const s = sessionOf(e.session);
        sessions.set(s.id, s);
        rematch("session", s.id, sessionPrs(s));
        return wake(s.projectId);
      }
      case "sessions.removed":
        sessions.delete(e.id);
        if (started.delete(e.id)) store().removeSession(e.id);
        rematch("session", e.id, null);
        return;
      case "tickets.upserted": {
        if (!tickets) return;
        const t = ticketOf(e.ticket);
        tickets.set(t.id, t);
        rematch("ticket", t.id, ticketPrs(t));
        fieldsMayChange([t.id]);
        return wake(t.projectId);
      }
      case "tickets.removed":
        tickets?.delete(e.id);
        if (links.delete(e.id)) store().unlink(e.id);
        rematch("ticket", e.id, null);
        return;
      case "hub.features": {
        const on = (e.features as { name: string }[]).some((f) => f.name === "tickets");
        if (on && !tickets) {
          await loadTickets();
          for (const id of projects.keys()) wake(id);
        } else if (!on && tickets) {
          tickets = null;
          for (const id of matches.ticket.keys()) rematch("ticket", id, null);
        }
        return;
      }
    }
  }

  return {
    async start(context: VerbContext) {
      base = context;
      running = true;
      links.clear();
      for (const l of store().links()) {
        links.set(l.ticketId, [
          ...(links.get(l.ticketId) ?? []),
          { repo: l.repo, number: l.number },
        ]);
      }
      started.clear();
      for (const [id, on] of store().sessions()) started.set(id, on);
      ready = (async () => {
        await readProjects();
        await loadSessions();
        await loadTickets();
      })();
      await ready;
      for (const repo of new Set([...projects.keys()].map(repoOf)))
        if (repo) schedule(runtimeOf(repo));
      rescheduleRemotes();
    },

    async stop() {
      running = false;
      if (remotesTimer !== undefined) clock.clearTimer(remotesTimer);
      remotesTimer = undefined;
      for (const rt of runtimes.values()) {
        if (rt.timer !== undefined) clock.clearTimer(rt.timer);
        if (rt.soonTimer !== undefined) clock.clearTimer(rt.soonTimer);
      }
      await Promise.all([...runtimes.values()].map((rt) => rt.queue));
      projects.clear();
      runtimes.clear();
      sessions.clear();
      tickets = null;
      fieldsDue.clear();
      fieldsFailed.clear();
      matches.ticket.clear();
      matches.session.clear();
      lastStatus.clear();
      links.clear();
      started.clear();
      lastNeedsYou = "[]";
      prDetails.clear();
      prFiles.clear();
      base = undefined;
    },

    /** The events the feature hears (6.5). */
    async heard(event: HubEvent) {
      if (!running) return;
      try {
        await hearOne(event);
      } finally {
        // A project renamed, hidden or gone, a ticket's key, tickets switched: what needs the
        // person may read differently. (Sessions' events change it only through a match.)
        if (/^(projects|tickets)\.|^hub\.features$/.test(event.type)) needsYouMayChange();
      }
    },

    // --- What the verbs read ---

    status(projectId: string): RepoStatus {
      ctx();
      if (!projects.has(projectId)) throw new VerbFailure(`no project ${projectId}`);
      return status(projectId);
    },

    /** A project's PRs as shown, open first; only open ones unless `all`. */
    forProject(projectId: string, open: boolean): PrView[] {
      ctx();
      const repo = repoOf(projectId);
      if (!repo) return [];
      return [...runtimeOf(repo).prs.values()]
        .map(viewOf)
        .filter((pr) => !open || pr.state === "open" || pr.state === "draft")
        .sort(byShownOrder)
        .slice(0, 50);
    },

    /** How many PRs the project's repo has open, over all of them, not only the 50 listed. */
    counts(projectId: string): PrCounts {
      ctx();
      const repo = repoOf(projectId);
      const open = repo
        ? [...runtimeOf(repo).prs.values()].filter((pr) => pr.state === "OPEN").map(viewOf)
        : [];
      return {
        open: open.length,
        draft: open.filter((pr) => pr.state === "draft").length,
        failing: open.filter((pr) => pr.checks?.state === "failing").length,
        checksUnread: open.filter((pr) => pr.checks === null).length,
      };
    },

    /** The PRs merged in [from, to), from the whole index, and how far that index is read; undefined for a project pulls doesn't know (yet). */
    merged(projectId: string, from: string, to: string): MergedIn | undefined {
      ctx();
      if (!projects.has(projectId)) return undefined;
      const repo = repoOf(projectId);
      if (!repo) return { repo: null, indexed: false, current: false, readTo: null, prs: [] };
      const rt = runtimeOf(repo);
      const row = store().repo(repo);
      const at = (iso: string) => Date.parse(iso);
      return {
        repo,
        indexed: row.filled,
        current: watched(repo) && rt.state === "ok",
        readTo: rt.checkedAt === null ? row.cursor : new Date(rt.checkedAt).toISOString(),
        prs: [...rt.prs.values()]
          .filter(
            (pr) => pr.mergedAt !== null && at(pr.mergedAt) >= at(from) && at(pr.mergedAt) < at(to),
          )
          .map((pr) => ({
            number: pr.number,
            title: pr.title,
            url: pr.url,
            mergedAt: pr.mergedAt!,
          }))
          .sort((a, b) => at(a.mergedAt) - at(b.mergedAt)),
      };
    },

    /** Which of the project's tickets and sessions show which PRs, and those PRs. */
    matchesOf(projectId: string): {
      matches: {
        on: "ticket" | "session";
        id: string;
        prs: number[];
        review?: Review | null;
      }[];
      prs: PrView[];
    } {
      ctx();
      const repo = repoOf(projectId);
      if (!repo) return { matches: [], prs: [] };
      const out: ReturnType<typeof this.matchesOf>["matches"] = [];
      const numbers = new Set<number>();
      const owners = { ticket: tickets ?? new Map<string, Ticket>(), session: sessions };
      for (const on of ["ticket", "session"] as const) {
        for (const [id, m] of matches[on]) {
          if (owners[on].get(id)?.projectId !== projectId) continue;
          out.push({
            on,
            id,
            prs: m.numbers,
            ...(on === "session" ? { review: reviewOf(id) } : {}),
          });
          m.numbers.forEach((n) => numbers.add(n));
        }
      }
      return { matches: out, prs: views({ repo, numbers: [...numbers] }) };
    },

    ticket(projectId: string, ref: string): { id: string; key: string; prs: PrView[] } {
      ctx();
      if (!tickets)
        throw new VerbFailure("the tickets feature isn't running, so no ticket has PRs");
      const want = ref.toLowerCase();
      const t = [...tickets.values()].find(
        (x) => x.projectId === projectId && (x.id === ref || x.key.toLowerCase() === want),
      );
      if (!t) throw new VerbFailure(`no ticket ${ref} in project ${projectId}`);
      return { id: t.id, key: t.key, prs: views(ticketPrs(t)) };
    },

    session(sessionId: string): {
      branch: string | null;
      prs: PrView[];
      review: Review | null;
    } {
      ctx();
      const s = sessions.get(sessionId);
      if (!s) throw new VerbFailure(`no session ${sessionId}`);
      return { branch: s.gitBranch, prs: views(sessionPrs(s)), review: reviewOf(s.id) };
    },

    /** The tickets of the project that show this PR of its repo. */
    ticketsShowing(projectId: string, number: number): { id: string; key: string }[] {
      const repo = repoOf(projectId);
      return repo ? ticketsShowing(projectId, repo, number) : [];
    },

    /** The project's folder. */
    folderOf(projectId: string): string {
      const project = projects.get(projectId);
      if (!project) throw new VerbFailure(`no project ${projectId}`);
      return project.path;
    },

    /** A session was started on a PR (pulls.startSession): it shows that PR from now on. */
    startedOn(sessionId: string, repo: string, number: number, commit: string) {
      if (!running) return;
      const on = { repo, number, commit, startedAt: new Date(clock.now()).toISOString() };
      store().addSession(sessionId, on);
      started.set(sessionId, on);
      // Its event may not have reached pulls yet: then it matches when it does.
      const s = sessions.get(sessionId);
      if (s) rematch("session", s.id, sessionPrs(s), true);
    },

    /** Every PR that needs the person, per project not hidden (pr-attention.md 3). */
    needsYou(): NeedsYouList {
      ctx();
      return needsYou();
    },

    /** The project's open PRs no ticket of it shows, and whether tickets runs to make one. */
    unmatched(projectId: string): { prs: PrView[]; tickets: boolean } {
      ctx();
      if (!projects.has(projectId)) throw new VerbFailure(`no project ${projectId}`);
      return { prs: unmatched(projectId), tickets: !!tickets };
    },

    /**
     * Make a ticket (pr-attention.md 4): a local ticket titled as the PR, through `create`
     * (tickets.create, called with the caller's own context), then linked to the PR.
     */
    async makeTicket(
      projectId: string,
      number: number,
      create: (input: { projectId: string; title: string }) => Promise<unknown>,
    ): Promise<{ id: string; key: string }> {
      ctx();
      if (!tickets)
        throw new VerbFailure("the tickets feature isn't running, so no ticket can be made");
      if (!projects.has(projectId)) throw new VerbFailure(`no project ${projectId}`);
      const repo = repoOf(projectId);
      if (!repo) throw new VerbFailure(message(projectId, null) ?? "No GitHub repo.");
      const pr = runtimeOf(repo).prs.get(number);
      if (!pr) throw new VerbFailure(`dev-hub doesn't know ${repo}#${number} (yet)`);
      const shownOn = ticketShowing(projectId, repo, number);
      if (shownOn) throw new VerbFailure(`#${number} already shows on ${shownOn.key}`);
      // Two calls at once for one PR would both pass the check above: the second is refused.
      const making = `${projectId}:${repo}#${number}`;
      if (makingTickets.has(making))
        throw new VerbFailure(`a ticket for #${number} is being made already`);
      makingTickets.add(making);
      try {
        // One line, without control characters, at most tickets' 180.
        const title =
          pr.title.replace(CONTROL, " ").trim().slice(0, 180).trim() || `Pull request #${number}`;
        const { ticket } = (await create({ projectId, title })) as {
          ticket: { id: string; projectId: string; key: string; category: "open" | "done" };
        };
        store().link(ticket.id, repo, number);
        links.set(ticket.id, [...(links.get(ticket.id) ?? []), { repo, number }]);
        // tickets' event may not have reached pulls yet: the ticket is known now.
        if (tickets && running) {
          const t = tickets.get(ticket.id) ?? ticketOf(ticket);
          tickets.set(t.id, t);
          rematch("ticket", t.id, ticketPrs(t));
          fieldsMayChange([t.id]);
        }
        return { id: ticket.id, key: ticket.key };
      } finally {
        makingTickets.delete(making);
      }
    },

    // --- What pulls.pullRequest reads (ticket-page.md 6.1) ---

    /** The GitHub repo a project pushes to; refuses with why when it has none. */
    repoFor(projectId: string): string {
      ctx();
      if (!projects.has(projectId)) throw new VerbFailure(`no project ${projectId}`);
      const repo = repoOf(projectId);
      if (!repo) throw new VerbFailure(message(projectId, null) ?? "No GitHub repo.");
      return repo;
    },

    /**
     * Why GitHub shouldn't be asked for this repo now (its limit used up, or its budget below
     * the floor pulls keeps), or null when it may be.
     */
    limit(repo: string): string | null {
      const rt = runtimeOf(repo);
      const now = clock.now();
      if (rt.budget && rt.budget.remaining < RHYTHM.floor && rt.budget.resetAt > now) {
        return (
          `GitHub's budget is low (${rt.budget.remaining} points left); pulls asks again ` +
          `after it refills at ${clockTime(rt.budget.resetAt)}.`
        );
      }
      if (rt.state === "rateLimited" && (rt.waitUntil ?? 0) > now) {
        return words(repo, rt, "rateLimited", rt.waitUntil, null);
      }
      return null;
    },

    /** A read outside the poll answered: its budget counts; a limit it hit holds the poll too. */
    noted(repo: string, outcome: { budget: Budget | null } | { failure: Failure }) {
      const rt = runtimeOf(repo);
      if ("budget" in outcome) {
        if (outcome.budget) rt.budget = outcome.budget;
      } else if (outcome.failure.kind === "rateLimited") {
        rt.state = "rateLimited";
        rt.waitUntil = outcome.failure.until;
      }
      publish(repo);
    },

    /** What to tell the person about a failed read of the repo, in pulls' words. */
    failureWords(repo: string, failure: Failure): string {
      const rt = runtimeOf(repo);
      return (
        words(
          repo,
          rt,
          failure.kind,
          failure.kind === "rateLimited" ? failure.until : null,
          failure.kind === "network" ? failure.detail : null,
        ) ?? "GitHub couldn't be read."
      );
    },

    prDetails,
    prFiles,

    /**
     * What the poll knows of a PR now (its state, update time, checks and review), as one
     * string: a detail read at another version is out of date. "" when the poll hasn't it.
     */
    polled(repo: string, number: number): string {
      const pr = runtimeOf(repo).prs.get(number);
      return pr ? JSON.stringify(viewOf(pr)) : "";
    },

    /** The poll's copy of a PR (its node id, state, draft), or undefined when it hasn't it. */
    stored(repo: string, number: number): StoredPr | undefined {
      return runtimeOf(repo).prs.get(number);
    },

    /**
     * After a write (ADR 0009): the repo is read again soon, without Check now's 10 s
     * refusal. Writes while one is waiting share it, and these polls start at most once
     * every RHYTHM.soon, so a burst of writes asks GitHub once. A used-up limit is waited out.
     */
    soon(repo: string) {
      const rt = runtimes.get(repo);
      if (!running || !rt || rt.soonTimer !== undefined) return;
      const at = Math.max(clock.now(), (rt.soonAt ?? -Infinity) + RHYTHM.soon);
      rt.soonTimer = clock.setTimer(() => {
        rt.soonTimer = undefined;
        rt.soonAt = clock.now();
        if (!running || (rt.waitUntil !== null && rt.waitUntil > clock.now())) return;
        enqueue(rt).catch((error: unknown) =>
          console.error(`pulls: polling ${rt.repo} after a write failed`, error),
        );
      }, at - clock.now());
    },

    /** Check now (pulls.refresh): the remote read again, then one poll. */
    async refresh(projectId: string): Promise<RepoStatus> {
      const project = projects.get(projectId);
      if (!project) throw new VerbFailure(`no project ${projectId}`);
      const repo = repoOf(projectId);
      const rt = repo ? runtimeOf(repo) : null;
      const now = clock.now();
      if (rt?.refreshedAt != null && now - rt.refreshedAt < RHYTHM.refresh) {
        throw new VerbFailure(
          `${rt.repo} was checked ${Math.round((now - rt.refreshedAt) / 1000)} s ago; ` +
            `the next check may run at ${new Date(rt.refreshedAt + RHYTHM.refresh).toISOString()}.`,
        );
      }
      await readProject({ ...project, id: projectId });
      const after = repoOf(projectId);
      if (after) {
        const target = runtimeOf(after);
        target.refreshedAt = clock.now();
        // GitHub's limit is used up: Check now waits for its reset like the poll does.
        if (target.waitUntil !== null && target.waitUntil > clock.now()) return status(projectId);
        // Check now asks again at once, even while waiting out a backoff.
        target.failures = 0;
        if (target.timer !== undefined) clock.clearTimer(target.timer);
        target.timer = undefined;
        await enqueue(target);
      }
      return status(projectId);
    },
  };
}

export type Poller = ReturnType<typeof createPoller>;

/** A copy read from GitHub on demand: when, and at which polled version of its PR. */
export type Copy<T> = { value: T; at: number; version: string };
