// Search over sessions' titles and stored message text, through a full-text
// index (D16). The index is an FTS5 table with the trigram tokenizer, so any
// part of a word matches, as the scan it replaces did. SQLite triggers on
// `sessions_items` keep it current: every item the host stores (streamed
// replies included, as they are stored again), replaced or deleted (with its
// session, by cascade) updates the index in the same write. It holds only
// what can be read again from `sessions_items`, so `rebuildSearchIndex` can
// make it again at any time; Claude Code's transcripts stay untouched (P1).

import type { DatabaseSync } from "@dev-hub/core";
import type { SessionSummary } from "./chat.ts";
import { fromRow, type SessionRow } from "./store.ts";

export type SearchHit = {
  session: SessionSummary;
  /** A short piece of the first matching message, or null when only the title matched. */
  snippet: string | null;
};

const SEARCH_LIMIT = 50;
const SNIPPET_BEFORE = 20;
const SNIPPET_LENGTH = 140;
/** The trigram index matches queries of at least this many characters; shorter ones scan it. */
const TRIGRAM = 3;

/**
 * Indexes the text of the item `row` names (`new` in a trigger, `i` over
 * `sessions_items`) when it is one of the user's messages or Claude's replies.
 */
const indexItem = (row: "new" | "i") =>
  `INSERT INTO sessions_search (rowid, text, session_id)
     SELECT ${row}.seq, json_extract(${row}.data, '$.text'), ${row}.session_id
     ${row === "i" ? "FROM sessions_items AS i" : ""}
     WHERE json_extract(${row}.data, '$.kind') IN ('user', 'assistant')
       AND json_extract(${row}.data, '$.text') IS NOT NULL;`;

export const searchMigrations = [
  {
    // rowid is the item's `seq`, so an item's index row is found from the item.
    id: "012-search-index",
    sql: `CREATE VIRTUAL TABLE sessions_search USING fts5(
      text, session_id UNINDEXED, tokenize = 'trigram case_sensitive 0'
    );
    CREATE TRIGGER sessions_search_insert AFTER INSERT ON sessions_items BEGIN
      ${indexItem("new")}
    END;
    CREATE TRIGGER sessions_search_update AFTER UPDATE OF data ON sessions_items BEGIN
      DELETE FROM sessions_search WHERE rowid = old.seq;
      ${indexItem("new")}
    END;
    CREATE TRIGGER sessions_search_delete AFTER DELETE ON sessions_items BEGIN
      DELETE FROM sessions_search WHERE rowid = old.seq;
    END;
    ${indexItem("i")}`,
  },
];

/** Makes the index again from the stored items. Returns how many messages it holds. */
export function rebuildSearchIndex(db: DatabaseSync): number {
  db.exec("BEGIN");
  try {
    db.exec(`DELETE FROM sessions_search; ${indexItem("i")}`);
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  return (db.prepare("SELECT count(*) AS n FROM sessions_search").get() as { n: number }).n;
}

/** A LIKE pattern that matches `text` literally anywhere (escape character `\`). */
export const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** An FTS5 query for `text` as one literal phrase: its trigrams, in order. */
const phrase = (text: string) => `"${text.replace(/"/g, '""')}"`;

/** About SNIPPET_LENGTH characters of `text` around the first match of `query`, one line. */
export function snippetOf(text: string, query: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const end = Math.min(flat.length, start + SNIPPET_LENGTH);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/**
 * Sessions whose title or stored message text (the user's and Claude's)
 * contains `query`, ignoring case; the most recently changed first, at most
 * SEARCH_LIMIT, each with its first matching message.
 */
export function searchSessions(db: DatabaseSync, query: string, projectId?: string): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  // Below three characters the trigram index can't match; scanning its plain
  // text is still far cheaper than reading the items' JSON. Length in code
  // points, as the tokenizer counts them.
  // oxlint-disable-next-line no-misused-spread
  const indexed = [...q].length >= TRIGRAM;
  const matches = indexed ? "sessions_search MATCH :phrase" : "text LIKE :pattern ESCAPE '\\'";
  const rows = db
    .prepare(
      // Each session's first match by rowid alone; the text is read only for
      // the sessions returned (reading it for every match costs most).
      `WITH hits AS (
         SELECT session_id, min(rowid) AS first FROM sessions_search WHERE ${matches}
         GROUP BY session_id
       )
       SELECT s.*, (SELECT text FROM sessions_search WHERE rowid = hits.first) AS hit
       FROM sessions_sessions s
       LEFT JOIN hits ON hits.session_id = s.id
       WHERE (:project IS NULL OR s.project_id = :project)
         AND (hits.session_id IS NOT NULL
           OR COALESCE(s.custom_title, s.title) LIKE :pattern ESCAPE '\\')
       ORDER BY s.updated_at DESC, s.rowid DESC
       LIMIT :limit`,
    )
    .all({
      ...(indexed ? { phrase: phrase(q) } : {}),
      pattern: likePattern(q),
      project: projectId ?? null,
      limit: SEARCH_LIMIT,
    }) as (SessionRow & { hit: string | null })[];
  return rows.map((row) => ({
    session: fromRow(row),
    snippet: row.hit === null ? null : snippetOf(row.hit, q),
  }));
}
