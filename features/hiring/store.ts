// The hiring table (hiring_candidates) behind one small API. A candidate is a
// row and nothing else: no file exists for it until the person hires it.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "@dev-hub/core";
import { asksOf, parseAgent, summaryOf } from "./candidate.ts";
import {
  PLUGIN_NAME,
  type Author,
  type Candidate,
  type CandidateStatus,
  type Destination,
  type Request,
  type RequestStatus,
  type ThreadEntry,
} from "./contract.ts";

export const migrations = [
  {
    id: "001-create-candidates",
    sql: `CREATE TABLE hiring_candidates (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      content TEXT NOT NULL,
      reason TEXT NOT NULL,
      destination TEXT NOT NULL,
      status TEXT NOT NULL,
      revision INTEGER NOT NULL,
      proposed_by TEXT NOT NULL,
      proposer_session TEXT,
      decline_reason TEXT,
      hired_as TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      decided_at TEXT
    );
    CREATE INDEX hiring_candidates_project ON hiring_candidates (project_id, created_at);
    CREATE INDEX hiring_candidates_name ON hiring_candidates (name, status);`,
  },
  {
    // T-49 (docs/specs/hiring-discuss.md): briefs, a candidate's thread, its revisions
    // (each one kept; the current one seeded) and hiring's own small state.
    id: "002-discuss-and-recruiter",
    sql: `ALTER TABLE hiring_candidates ADD COLUMN request_id TEXT;
    CREATE TABLE hiring_revisions (
      candidate_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content TEXT NOT NULL,
      reason TEXT NOT NULL,
      destination TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (candidate_id, revision)
    );
    INSERT INTO hiring_revisions (candidate_id, revision, content, reason, destination, created_at)
      SELECT id, revision, content, reason, destination, updated_at FROM hiring_candidates;
    CREATE TABLE hiring_thread (
      id TEXT PRIMARY KEY,
      candidate_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      author TEXT NOT NULL,
      session_id TEXT,
      part TEXT,
      quote TEXT,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX hiring_thread_candidate ON hiring_thread (candidate_id, created_at);
    CREATE TABLE hiring_requests (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      requester_session TEXT,
      requester_title TEXT,
      need TEXT NOT NULL,
      context TEXT,
      constraints TEXT,
      destination TEXT,
      status TEXT NOT NULL,
      candidate_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX hiring_requests_project ON hiring_requests (project_id, created_at);
    CREATE TABLE hiring_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  },
  {
    // T-54: a revision's note (what changed and why), and the revision each chat last got of a
    // candidate pinned to it as context (the recruiter's chat).
    id: "003-revision-notes-and-chats",
    sql: `ALTER TABLE hiring_revisions ADD COLUMN note TEXT;
    CREATE TABLE hiring_context_sent (
      candidate_id TEXT NOT NULL,
      chat TEXT NOT NULL,
      revision INTEGER NOT NULL,
      PRIMARY KEY (candidate_id, chat)
    );`,
  },
];

type Row = {
  id: string;
  project_id: string;
  name: string;
  content: string;
  reason: string;
  destination: Destination;
  status: CandidateStatus;
  revision: number;
  proposed_by: "user" | "agent";
  proposer_session: string | null;
  decline_reason: string | null;
  hired_as: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
  request_id: string | null;
};

const SELECT = "SELECT c.* FROM hiring_candidates c";

function toCandidate(row: Row): Candidate {
  const parsed = parseAgent(row.content);
  const fm = "problem" in parsed ? {} : parsed.frontmatter;
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    ...summaryOf(fm),
    content: row.content,
    reason: row.reason,
    to: row.destination,
    status: row.status,
    revision: row.revision,
    asks: asksOf(fm),
    hiresAs: `${PLUGIN_NAME[row.destination]}:${row.name}`,
    proposedBy: row.proposed_by,
    declineReason: row.decline_reason,
    hiredAs: row.hired_as,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    decidedAt: row.decided_at,
    requestId: row.request_id,
  };
}

type ThreadRow = {
  id: string;
  candidate_id: string;
  revision: number;
  author: Author;
  session_id: string | null;
  part: string | null;
  quote: string | null;
  text: string;
  created_at: string;
};

const toEntry = (r: ThreadRow): ThreadEntry => ({
  id: r.id,
  candidateId: r.candidate_id,
  revision: r.revision,
  author: r.author,
  sessionId: r.session_id,
  part: r.part,
  quote: r.quote,
  text: r.text,
  createdAt: r.created_at,
});

type RequestRow = {
  id: string;
  project_id: string;
  requester_session: string | null;
  requester_title: string | null;
  need: string;
  context: string | null;
  constraints: string | null;
  destination: Destination | null;
  status: RequestStatus;
  candidate_id: string | null;
  created_at: string;
  updated_at: string;
};

const toRequest = (r: RequestRow): Request => ({
  id: r.id,
  projectId: r.project_id,
  requesterSession: r.requester_session,
  requesterTitle: r.requester_title,
  need: r.need,
  context: r.context,
  constraints: r.constraints,
  to: r.destination,
  status: r.status,
  candidateId: r.candidate_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function createHiringStore(db: DatabaseSync) {
  const row = (id: string) => db.prepare(`${SELECT} WHERE c.id = ?`).get(id) as Row | undefined;
  const requestRow = (id: string) =>
    db.prepare("SELECT * FROM hiring_requests WHERE id = ?").get(id) as RequestRow | undefined;
  const keepRevision = (c: Candidate, note: string | null = null) =>
    db
      .prepare(
        `INSERT OR REPLACE INTO hiring_revisions
          (candidate_id, revision, content, reason, destination, created_at, note)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(c.id, c.revision, c.content, c.reason, c.to, c.updatedAt, note);
  const now = () => new Date().toISOString();
  return {
    get(id: string): Candidate | null {
      const r = row(id);
      return r ? toCandidate(r) : null;
    },
    /** The session that proposed it, for a decline's reason; in no output. */
    proposerSession(id: string): string | null {
      return row(id)?.proposer_session ?? null;
    },
    waitingNamed(name: string): Candidate | null {
      const r = db.prepare(`${SELECT} WHERE c.name = ? AND c.status = 'waiting'`).get(name) as
        | Row
        | undefined;
      return r ? toCandidate(r) : null;
    },
    list(filter: { projectId?: string; status?: CandidateStatus }): Candidate[] {
      const where: string[] = [];
      const args: string[] = [];
      if (filter.projectId) {
        where.push("c.project_id = ?");
        args.push(filter.projectId);
      }
      if (filter.status) {
        where.push("c.status = ?");
        args.push(filter.status);
      }
      const sql =
        SELECT +
        (where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "") +
        " ORDER BY c.created_at DESC, c.id";
      return (db.prepare(sql).all(...args) as Row[]).map(toCandidate);
    },
    create(c: {
      projectId: string;
      name: string;
      content: string;
      reason: string;
      to: Destination;
      proposedBy: "user" | "agent";
      proposerSession: string | null;
      requestId?: string | null;
    }): Candidate {
      const id = randomUUID();
      const at = now();
      db.prepare(
        `INSERT INTO hiring_candidates (id, project_id, name, content, reason, destination,
          status, revision, proposed_by, proposer_session, request_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'waiting', 1, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        c.projectId,
        c.name,
        c.content,
        c.reason,
        c.to,
        c.proposedBy,
        c.proposerSession,
        c.requestId ?? null,
        at,
        at,
      );
      const created = this.get(id)!;
      keepRevision(created);
      return created;
    },
    // Each change below applies only to a candidate still waiting (at the revision named), and
    // gives null when it no longer is: a decision or a revision is never written over.
    revise(
      id: string,
      revision: number,
      change: { content?: string; reason?: string; to?: Destination; note: string },
    ): Candidate | null {
      const r = row(id)!;
      const { changes } = db
        .prepare(
          `UPDATE hiring_candidates SET content = ?, reason = ?, destination = ?,
            revision = revision + 1, updated_at = ?
           WHERE id = ? AND status = 'waiting' AND revision = ?`,
        )
        .run(
          change.content ?? r.content,
          change.reason ?? r.reason,
          change.to ?? r.destination,
          now(),
          id,
          revision,
        );
      if (changes !== 1) return null;
      const revised = this.get(id)!;
      keepRevision(revised, change.note);
      return revised;
    },
    /** Every revision of a candidate, oldest first, with the note that came with it. */
    revisions(
      id: string,
    ): { revision: number; content: string; note: string | null; createdAt: string }[] {
      return db
        .prepare(
          `SELECT revision, content, note, created_at AS createdAt FROM hiring_revisions
           WHERE candidate_id = ? ORDER BY revision`,
        )
        .all(id) as { revision: number; content: string; note: string | null; createdAt: string }[];
    },
    /** The revision a chat last got of a candidate pinned to it; null: never. */
    sentTo(candidateId: string, chat: string): number | null {
      const r = db
        .prepare("SELECT revision FROM hiring_context_sent WHERE candidate_id = ? AND chat = ?")
        .get(candidateId, chat) as { revision: number } | undefined;
      return r?.revision ?? null;
    },
    recordSent(candidateId: string, chat: string, revision: number): void {
      db.prepare(
        `INSERT INTO hiring_context_sent (candidate_id, chat, revision) VALUES (?, ?, ?)
         ON CONFLICT (candidate_id, chat) DO UPDATE SET revision = excluded.revision`,
      ).run(candidateId, chat, revision);
    },
    /** A revision as it was proposed, or null. */
    revision(id: string, revision: number): { revision: number; content: string } | null {
      const r = db
        .prepare(
          "SELECT revision, content FROM hiring_revisions WHERE candidate_id = ? AND revision = ?",
        )
        .get(id, revision) as { revision: number; content: string } | undefined;
      return r ?? null;
    },
    // A candidate's thread (docs/specs/hiring-discuss.md 6).
    thread(candidateId: string): ThreadEntry[] {
      return (
        db
          .prepare("SELECT * FROM hiring_thread WHERE candidate_id = ? ORDER BY created_at, rowid")
          .all(candidateId) as ThreadRow[]
      ).map(toEntry);
    },
    /**
     * Adds an entry while the candidate still waits at exactly this revision; null when it
     * no longer does (decided, or revised meanwhile).
     */
    addEntry(e: {
      candidateId: string;
      revision: number;
      author: Author;
      sessionId: string | null;
      part: string | null;
      quote: string | null;
      text: string;
    }): ThreadEntry | null {
      const id = randomUUID();
      const { changes } = db
        .prepare(
          `INSERT INTO hiring_thread
            (id, candidate_id, revision, author, session_id, part, quote, text, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? FROM hiring_candidates
            WHERE id = ? AND status = 'waiting' AND revision = ?`,
        )
        .run(
          id,
          e.candidateId,
          e.revision,
          e.author,
          e.sessionId,
          e.part,
          e.quote,
          e.text,
          now(),
          e.candidateId,
          e.revision,
        );
      if (changes !== 1) return null;
      const r = db.prepare("SELECT * FROM hiring_thread WHERE id = ?").get(id) as ThreadRow;
      return toEntry(r);
    },
    // Briefs (hiring.request).
    request(id: string): Request | null {
      const r = requestRow(id);
      return r ? toRequest(r) : null;
    },
    requests(filter: { projectId?: string; status?: RequestStatus }): Request[] {
      const where: string[] = [];
      const args: string[] = [];
      if (filter.projectId) {
        where.push("project_id = ?");
        args.push(filter.projectId);
      }
      if (filter.status) {
        where.push("status = ?");
        args.push(filter.status);
      }
      const sql =
        "SELECT * FROM hiring_requests" +
        (where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "") +
        " ORDER BY created_at DESC, id";
      return (db.prepare(sql).all(...args) as RequestRow[]).map(toRequest);
    },
    addRequest(r: {
      projectId: string;
      requesterSession: string | null;
      requesterTitle: string | null;
      need: string;
      context: string | null;
      constraints: string | null;
      to: Destination | null;
    }): Request {
      const id = randomUUID();
      const at = now();
      db.prepare(
        `INSERT INTO hiring_requests (id, project_id, requester_session, requester_title, need,
          context, constraints, destination, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      ).run(
        id,
        r.projectId,
        r.requesterSession,
        r.requesterTitle,
        r.need,
        r.context,
        r.constraints,
        r.to,
        at,
        at,
      );
      return toRequest(requestRow(id)!);
    },
    /** Moves a brief on: proposed (with its candidate) or closed. */
    setRequest(id: string, status: RequestStatus, candidateId?: string): Request | null {
      db.prepare(
        `UPDATE hiring_requests SET status = ?, candidate_id = COALESCE(?, candidate_id),
          updated_at = ? WHERE id = ?`,
      ).run(status, candidateId ?? null, now(), id);
      const r = requestRow(id);
      return r ? toRequest(r) : null;
    },
    /** The projects with an open or proposed brief, or a waiting candidate: the recruiter's reach. */
    activeProjects(): string[] {
      const rows = db
        .prepare(
          `SELECT project_id FROM hiring_candidates WHERE status = 'waiting'
           UNION SELECT project_id FROM hiring_requests WHERE status IN ('open', 'proposed')`,
        )
        .all() as { project_id: string }[];
      return rows.map((r) => r.project_id);
    },
    /**
     * Who asked for a candidate: its brief's requester, else the session that proposed it,
     * unless that was the recruiter. Kept out of outputs, like the proposer.
     */
    requesterOf(candidateId: string, recruiter: string | null): string | null {
      const r = row(candidateId);
      if (!r) return null;
      const brief = r.request_id ? requestRow(r.request_id) : undefined;
      if (brief?.requester_session) return brief.requester_session;
      const proposer = r.proposer_session;
      return proposer && proposer !== recruiter ? proposer : null;
    },
    // hiring_state: the guide and the recruiter's session and project.
    state(key: string): string | null {
      const r = db.prepare("SELECT value FROM hiring_state WHERE key = ?").get(key) as
        | { value: string }
        | undefined;
      return r?.value ?? null;
    },
    setState(key: string, value: string | null): void {
      if (value === null) db.prepare("DELETE FROM hiring_state WHERE key = ?").run(key);
      else {
        db.prepare(
          `INSERT INTO hiring_state (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        ).run(key, value);
      }
    },
    hired(
      id: string,
      revision: number,
      hire: { content: string; to: Destination; hiredAs: string },
    ): Candidate | null {
      const at = now();
      const { changes } = db
        .prepare(
          `UPDATE hiring_candidates SET status = 'hired', content = ?, destination = ?,
            hired_as = ?, decided_at = ?, updated_at = ?
           WHERE id = ? AND status = 'waiting' AND revision = ?`,
        )
        .run(hire.content, hire.to, hire.hiredAs, at, at, id, revision);
      return changes === 1 ? this.get(id) : null;
    },
    declined(id: string, reason: string | null): Candidate | null {
      const at = now();
      const { changes } = db
        .prepare(
          `UPDATE hiring_candidates SET status = 'declined', decline_reason = ?, decided_at = ?,
            updated_at = ? WHERE id = ? AND status = 'waiting'`,
        )
        .run(reason, at, at, id);
      return changes === 1 ? this.get(id) : null;
    },
  };
}

export type HiringStore = ReturnType<typeof createHiringStore>;
