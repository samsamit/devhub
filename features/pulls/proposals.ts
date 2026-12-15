// Proposed GitHub actions (docs/specs/pr-proposals.md, ADR 0019): the store, the hash an
// approval pins, the person's edits checked against what was proposed, and telling the
// proposing session. dev-hub's own data, in `pulls_proposals`.

import {
  canonicalJson,
  sha256,
  VerbFailure,
  type DatabaseSync,
  type VerbContext,
} from "@dev-hub/core";
import {
  Action,
  Result,
  SentAction,
  type Approved,
  type Proposal,
  type ProposalEvent,
  type ProposalStatus,
} from "./proposal-contract.ts";

/** How long a proposal waits for the person. */
export const LIFETIME_MS = 7 * 86_400_000;
/** Waiting proposals one proposer may have. */
export const WAITING_MAX = 10;

export const proposalMigration = {
  // Proposed GitHub actions on a PR (pr-proposals.md 3).
  id: "006-proposals",
  sql: `CREATE TABLE pulls_proposals (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    actions TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    hash TEXT NOT NULL,
    proposed_by TEXT NOT NULL,
    proposer_session TEXT,
    proposer_title TEXT,
    decline_reason TEXT,
    sent TEXT,
    edited INTEGER NOT NULL DEFAULT 0,
    head TEXT,
    results TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE INDEX pulls_proposals_pr ON pulls_proposals (project_id, number, created_at);
  CREATE INDEX pulls_proposals_status ON pulls_proposals (status, expires_at);`,
};

type Row = Record<string, string | number | null>;

const parse = <T>(text: unknown, schema: { parse: (v: unknown) => T }): T =>
  schema.parse(JSON.parse(String(text)));

function fromRow(r: Row): Proposal {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    repo: String(r.repo),
    number: Number(r.number),
    title: String(r.title),
    commit: String(r.commit_sha),
    actions: parse(r.actions, Action.array()),
    reason: String(r.reason),
    status: String(r.status) as ProposalStatus,
    revision: Number(r.revision),
    hash: String(r.hash),
    proposedBy: r.proposed_by === "agent" ? "agent" : "user",
    proposerSession: (r.proposer_session as string | null) ?? null,
    proposerTitle: (r.proposer_title as string | null) ?? null,
    declineReason: (r.decline_reason as string | null) ?? null,
    sent: r.sent === null ? null : parse(r.sent, SentAction.array()),
    edited: Number(r.edited) === 1,
    head: (r.head as string | null) ?? null,
    results: r.results === null ? null : parse(r.results, Result.array()),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    expiresAt: String(r.expires_at),
    decidedAt: (r.decided_at as string | null) ?? null,
  };
}

/** What an approval pins: the proposal, its revision, its PR and commit, its actions and reason. */
export const hashOf = (p: {
  id: string;
  revision: number;
  repo: string;
  number: number;
  commit: string;
  actions: readonly Action[];
  reason: string;
}) =>
  sha256(
    canonicalJson({
      id: p.id,
      revision: p.revision,
      repo: p.repo,
      number: p.number,
      commit: p.commit,
      actions: p.actions,
      reason: p.reason,
    }),
  );

export function createProposalStore(db: DatabaseSync) {
  const get = (id: string): Proposal | null => {
    const r = db.prepare("SELECT * FROM pulls_proposals WHERE id = ?").get(id) as Row | undefined;
    return r ? fromRow(r) : null;
  };
  /** Runs an update that names the row's expected state; the proposal after, or null when it moved. */
  const change = (id: string, sql: string, ...args: (string | number | null)[]) => {
    const out = db.prepare(sql).run(...args);
    return Number(out.changes) === 1 ? get(id) : null;
  };
  return {
    get,
    insert(p: Proposal) {
      db.prepare(
        `INSERT INTO pulls_proposals (id, project_id, repo, number, title, commit_sha, actions,
          reason, status, revision, hash, proposed_by, proposer_session, proposer_title,
          created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        p.id,
        p.projectId,
        p.repo,
        p.number,
        p.title,
        p.commit,
        JSON.stringify(p.actions),
        p.reason,
        p.status,
        p.revision,
        p.hash,
        p.proposedBy,
        p.proposerSession,
        p.proposerTitle,
        p.createdAt,
        p.updatedAt,
        p.expiresAt,
      );
      return get(p.id)!;
    },
    /** Proposals (a project's; one PR's with `number`), newest first. */
    list(projectId?: string, number?: number): Proposal[] {
      if (projectId === undefined) {
        return (
          db
            .prepare("SELECT * FROM pulls_proposals ORDER BY created_at DESC, id DESC")
            .all() as Row[]
        ).map(fromRow);
      }
      const rows =
        number === undefined
          ? db
              .prepare(
                "SELECT * FROM pulls_proposals WHERE project_id = ? ORDER BY created_at DESC, id DESC",
              )
              .all(projectId)
          : db
              .prepare(
                `SELECT * FROM pulls_proposals WHERE project_id = ? AND number = ?
                 ORDER BY created_at DESC, id DESC`,
              )
              .all(projectId, number);
      return (rows as Row[]).map(fromRow);
    },
    /** Waiting or sending proposals by this proposer (agents outside sessions share one count). */
    waitingBy(proposedBy: string, session: string | null): number {
      const r = db
        .prepare(
          `SELECT COUNT(*) AS n FROM pulls_proposals WHERE status IN ('waiting', 'sending')
           AND proposed_by = ? AND proposer_session IS ?`,
        )
        .get(proposedBy, session) as { n: number };
      return Number(r.n);
    },
    revise(
      id: string,
      expect: number,
      next: { commit: string; title: string; actions: Action[]; reason: string; hash: string },
      at: string,
    ) {
      return change(
        id,
        `UPDATE pulls_proposals SET commit_sha = ?, title = ?, actions = ?, reason = ?, hash = ?,
          revision = revision + 1, updated_at = ?
         WHERE id = ? AND status = 'waiting' AND revision = ?`,
        next.commit,
        next.title,
        JSON.stringify(next.actions),
        next.reason,
        next.hash,
        at,
        id,
        expect,
      );
    },
    /** A waiting proposal ends (withdrawn, declined, expired). */
    close(id: string, status: "withdrawn" | "declined" | "expired", at: string, reason?: string) {
      return change(
        id,
        `UPDATE pulls_proposals SET status = ?, decline_reason = ?, updated_at = ?, decided_at = ?
         WHERE id = ? AND status = 'waiting'`,
        status,
        reason ?? null,
        at,
        at,
        id,
      );
    },
    /** The person's approval begins, at the revision and hash they saw: stored before any send. */
    startSending(
      id: string,
      expect: { revision: number; hash: string },
      sent: SentAction[],
      edited: boolean,
      head: string,
      at: string,
    ) {
      return change(
        id,
        `UPDATE pulls_proposals SET status = 'sending', sent = ?, edited = ?, head = ?,
          results = '[]', updated_at = ?
         WHERE id = ? AND status = 'waiting' AND revision = ? AND hash = ?`,
        JSON.stringify(sent),
        edited ? 1 : 0,
        head,
        at,
        id,
        expect.revision,
        expect.hash,
      );
    },
    /**
     * An action's result, replacing what was there for it. False when the proposal isn't
     * sending any more (settled meanwhile): the sender must stop.
     */
    result(id: string, result: Result): boolean {
      const p = get(id);
      if (!p || p.status !== "sending") return false;
      const results = [...(p.results ?? []).filter((r) => r.of !== result.of), result];
      const out = db
        .prepare("UPDATE pulls_proposals SET results = ? WHERE id = ? AND status = 'sending'")
        .run(JSON.stringify(results), id);
      return Number(out.changes) === 1;
    },
    /** The send is over: approved, every action without a result skipped. */
    finish(id: string, at: string) {
      const p = get(id);
      if (!p || p.status !== "sending") return null;
      const results = (p.sent ?? []).map(
        (a) =>
          p.results?.find((r) => r.of === a.of) ?? {
            of: a.of,
            status: "skipped" as const,
            url: null,
            error: null,
          },
      );
      return change(
        id,
        `UPDATE pulls_proposals SET status = 'approved', results = ?, updated_at = ?,
          decided_at = ? WHERE id = ? AND status = 'sending'`,
        JSON.stringify(results),
        at,
        at,
        id,
      );
    },
    /** Proposals a stopped dev-hub left sending. */
    sending(): string[] {
      return (
        db.prepare("SELECT id FROM pulls_proposals WHERE status = 'sending'").all() as Row[]
      ).map((r) => String(r.id));
    },
    /** Waiting proposals whose time is up. */
    due(at: string): string[] {
      return (
        db
          .prepare("SELECT id FROM pulls_proposals WHERE status = 'waiting' AND expires_at <= ?")
          .all(at) as Row[]
      ).map((r) => String(r.id));
    },
  };
}

export type ProposalStore = ReturnType<typeof createProposalStore>;

/** The clock and the context pulls' start hook got, for messages that outlive a call. */
export type ProposalRuntime = {
  now: () => number;
  home?: VerbContext;
  /** Proposals an approval is sending now, in this process: a restart of pulls leaves them be. */
  sending: Set<string>;
};

export const iso = (rt: ProposalRuntime) => new Date(rt.now()).toISOString();

export function emit(ctx: VerbContext, proposal: Proposal) {
  ctx.emit({ type: "pulls.proposalUpserted", proposal } satisfies ProposalEvent);
  return proposal;
}

/** A proposal as reads give it: one whose time is up reads expired before the sweep stores it. */
export const asOfNow = (rt: ProposalRuntime, p: Proposal): Proposal =>
  p.status === "waiting" && p.expiresAt <= iso(rt) ? { ...p, status: "expired" } : p;

/** The proposal on this project and PR, or VerbFailure (a bound session reaches only its own). */
export function proposalOn(
  store: ProposalStore,
  projectId: string,
  number: number,
  id: string,
): Proposal {
  const p = store.get(id);
  if (!p || p.projectId !== projectId || p.number !== number) {
    throw new VerbFailure(`there is no proposal "${id}" on #${number} of project ${projectId}`);
  }
  return p;
}

export function mustWait(p: Proposal): void {
  if (p.status !== "waiting") throw new VerbFailure(`the proposal is ${p.status}, not waiting`);
}

/** Who may revise or withdraw it: the caller that proposed it, from the same session. */
export function mustBeProposer(ctx: VerbContext, p: Proposal): void {
  const same =
    (ctx.caller ?? "user") === p.proposedBy && (ctx.session ?? null) === p.proposerSession;
  if (!same) {
    throw new VerbFailure(
      "only the session that proposed it may revise or withdraw it; propose anew instead",
    );
  }
}

const KIND_WORDS = { comment: "comment", review: "review", reply: "reply", resolve: "resolve" };

/**
 * The person's approval applied to what was proposed (spec 1.6): actions and line comments
 * named by index, unique and in order; only texts and a review's event change. Throws
 * VerbFailure naming what is out of bounds. `bodyRule` checks a text as the write verbs do.
 */
export function applyEdits(
  actions: readonly Action[],
  approved: readonly Approved[],
  bodyRule: (what: string, text: string, mayBeEmpty?: boolean) => void,
): { sent: SentAction[]; edited: boolean } {
  if (approved.length === 0) throw new VerbFailure("approve at least one action, or decline");
  const sent: SentAction[] = [];
  let last = -1;
  for (const a of approved) {
    if (a.of <= last) {
      throw new VerbFailure("actions must each come once, in the order proposed");
    }
    last = a.of;
    const proposed = actions[a.of];
    if (!proposed) throw new VerbFailure(`the proposal has no action ${a.of + 1}`);
    if (proposed.kind !== a.kind) {
      throw new VerbFailure(
        `action ${a.of + 1} is a ${KIND_WORDS[proposed.kind]}, not a ${a.kind}`,
      );
    }
    const where = `action ${a.of + 1} (${a.kind})`;
    if (a.kind === "comment" || a.kind === "reply") {
      bodyRule(where, a.body);
      const p = proposed as Extract<Action, { kind: "comment" | "reply" }>;
      sent.push(
        p.kind === "reply"
          ? { of: a.of, kind: "reply", threadId: p.threadId, body: a.body }
          : { of: a.of, kind: "comment", body: a.body },
      );
    } else if (a.kind === "resolve") {
      const p = proposed as Extract<Action, { kind: "resolve" }>;
      sent.push({ of: a.of, kind: "resolve", threadId: p.threadId, resolved: p.resolved });
    } else {
      const p = proposed as Extract<Action, { kind: "review" }>;
      bodyRule(where, a.body, a.event === "approve");
      let lastComment = -1;
      const comments = a.comments.map((c) => {
        if (c.of <= lastComment) {
          throw new VerbFailure(
            `${where}: line comments must each come once, in the order proposed`,
          );
        }
        lastComment = c.of;
        const was = p.comments[c.of];
        if (!was) throw new VerbFailure(`${where} has no line comment ${c.of + 1}`);
        bodyRule(`${where}, line comment ${c.of + 1}`, c.body);
        return { ...was, body: c.body, of: c.of };
      });
      sent.push({ of: a.of, kind: "review", event: a.event, body: a.body, comments });
    }
  }
  return { sent, edited: changesOf(actions, sent).length > 0 };
}

/** What the person changed, in words for the proposer; empty when nothing. */
export function changesOf(actions: readonly Action[], sent: readonly SentAction[]): string[] {
  const out: string[] = [];
  const dropped = actions
    .map((a, of) => ({ a, of }))
    .filter(({ of }) => !sent.some((s) => s.of === of))
    .map(({ a, of }) => `${of + 1} (${a.kind})`);
  if (dropped.length) {
    out.push(
      `dropped action ${dropped.length > 1 ? `${dropped.slice(0, -1).join(", ")} and ${dropped.at(-1)}` : dropped[0]}`,
    );
  }
  for (const s of sent) {
    const a = actions[s.of]!;
    const parts: string[] = [];
    if (s.kind === "review" && a.kind === "review") {
      if (s.event !== a.event) parts.push(`the event changed to ${s.event}`);
      const gone = a.comments.map((_, k) => k).filter((k) => !s.comments.some((c) => c.of === k));
      if (gone.length) parts.push(`dropped line comment ${gone.map((k) => k + 1).join(", ")}`);
      if (s.body !== a.body) parts.push("edited the body");
      const edited = s.comments.filter((c) => c.body !== a.comments[c.of]!.body);
      if (edited.length)
        parts.push(`edited line comment ${edited.map((c) => c.of + 1).join(", ")}`);
    } else if ("body" in s && "body" in a && s.body !== a.body) parts.push("edited the text");
    if (parts.length) out.push(`action ${s.of + 1} (${s.kind}): ${parts.join("; ")}`);
  }
  return out;
}

/** Sessions whose `claude` runs or waits loaded: a message reaches them without resuming one. */
const LIVE = new Set(["starting", "running", "waiting", "idle"]);

/**
 * Tells the proposing session, best effort, through the feature's own context (a message from
 * "dev-hub pulls"). `wake`: the outcome of the person's click, sent even to a stopped session;
 * otherwise only to a live one.
 */
export async function tell(
  rt: ProposalRuntime,
  ctx: VerbContext,
  p: Proposal,
  text: string,
  options: { wake: boolean },
): Promise<void> {
  const via = rt.home ?? ctx;
  const id = p.proposerSession;
  if (!id || !via.verb?.("sessions.send")) return;
  try {
    if (!options.wake) {
      const { sessions } = (await via.call!("sessions.list", {})) as {
        sessions: { id: string; status: string }[];
      };
      const status = sessions.find((s) => s.id === id)?.status;
      if (!status || !LIVE.has(status)) return;
    }
    await via.call!("sessions.send", { id, text, from: "dev-hub pulls" });
  } catch {
    // Best effort: a gone session hears nothing.
  }
}

/** Expires every waiting proposal whose time is up, telling each live proposer. */
export function expireDue(rt: ProposalRuntime, ctx: VerbContext): void {
  const store = createProposalStore(ctx.db);
  const at = iso(rt);
  for (const id of store.due(at)) {
    const p = store.close(id, "expired", at);
    if (!p) continue;
    emit(ctx, p);
    void tell(
      rt,
      ctx,
      p,
      `[pulls] Your proposal ${p.id} for #${p.number} expired: the person didn't answer within ` +
        "7 days. Nothing was sent. Propose again if it still matters.",
      { wake: false },
    );
  }
}

/**
 * A send a stopped dev-hub cut off: approved with what is known (spec 1.7), never sent again,
 * and the proposer told. One still running in this process (pulls switched off and on) is left
 * to finish.
 */
export function settleCutOff(rt: ProposalRuntime, ctx: VerbContext): void {
  const store = createProposalStore(ctx.db);
  for (const id of store.sending()) {
    if (rt.sending.has(id)) continue;
    const p = store.finish(id, iso(rt));
    if (!p) continue;
    emit(ctx, p);
    const results = p.results ?? [];
    const count = results.filter((r) => r.status === "sent").length;
    void tell(
      rt,
      ctx,
      p,
      `[pulls] Your proposal ${p.id} for #${p.number} was being sent when dev-hub stopped: ` +
        `${count} of ${results.length} sent; ${
          results
            .filter((r) => r.status === "unknown")
            .map((r) => `action ${r.of + 1}`)
            .join(", ") || "none"
        } may or may not have gone; the rest weren't sent. Nothing is ` +
        "retried; read the pull request to see.",
      { wake: true },
    );
  }
}

/** The proposing session's title, for the card; null outside sessions. */
export async function sessionTitle(ctx: VerbContext): Promise<string | null> {
  if (!ctx.session || !ctx.verb?.("sessions.list")) return null;
  try {
    const { sessions } = (await ctx.call!("sessions.list", {})) as {
      sessions: { id: string; title: string }[];
    };
    return sessions.find((s) => s.id === ctx.session)?.title?.trim() || null;
  } catch {
    return null;
  }
}
