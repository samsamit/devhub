// Pages in SQLite (docs/specs/pages.md 2): dev-hub's own data, in `pages_pages`.

import type { DatabaseSync } from "@dev-hub/core";
import type { Chat, Page, PageFile } from "./contract.ts";

export const migrations = [
  {
    id: "001-create-pages",
    sql: `CREATE TABLE pages_pages (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      html TEXT NOT NULL,
      revision INTEGER NOT NULL,
      ticket_id TEXT,
      ticket_key TEXT,
      created_by TEXT,
      updated_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX pages_pages_project ON pages_pages (project_id, updated_at);
    CREATE INDEX pages_pages_ticket ON pages_pages (ticket_id);`,
  },
  {
    // T-28: pages linked to chats, and what each chat last got of the page.
    id: "002-page-chats",
    sql: `CREATE TABLE pages_chats (
      page_id TEXT NOT NULL,
      chat_kind TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      linked_at TEXT NOT NULL,
      sent_revision INTEGER,
      sent_text TEXT,
      PRIMARY KEY (page_id, chat_kind, chat_id)
    );
    CREATE INDEX pages_chats_chat ON pages_chats (chat_kind, chat_id);`,
  },
  {
    // T-98: the files stored with a page; their bytes are core's (ctx.files, owner: the page).
    id: "003-page-files",
    sql: `CREATE TABLE pages_files (
      page_id TEXT NOT NULL,
      name TEXT NOT NULL,
      file_id TEXT NOT NULL,
      type TEXT NOT NULL,
      size INTEGER NOT NULL,
      attached_at TEXT NOT NULL,
      PRIMARY KEY (page_id, name)
    );`,
  },
];

type FileRow = {
  page_id: string;
  name: string;
  file_id: string;
  type: string;
  size: number;
  attached_at: string;
};

/**
 * The names a page's `src` or `poster` refers to as `files/<name>` that it has
 * no file of: the agent is told, so a typo doesn't go unseen.
 */
/** `{ missing }` for an agent's reply, when the page refers to files it has none of. */
export function withMissing(page: Pick<Page, "html" | "files">): { missing?: string[] } {
  const missing = missingFiles(page);
  return missing.length > 0 ? { missing } : {};
}

export function missingFiles(page: Pick<Page, "html" | "files">): string[] {
  const have = new Set(page.files.map((f) => f.name));
  const named = [
    ...page.html.matchAll(/\b(?:src|poster)\s*=\s*["']?(?:\.\/)?files\/([^"'\s>]+)/gi),
  ].map((m) => m[1]!);
  return [...new Set(named)].filter((n) => !have.has(n));
}

/** Character references an attribute may write a file's path with (`files&#x2F;a&period;png`). */
const NAMED: Record<string, string> = { sol: "/", period: ".", lowbar: "_", hyphen: "-", amp: "&" };
const decoded = (html: string) =>
  html.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (whole, ref: string) => {
    if (ref[0] !== "#") return NAMED[ref.toLowerCase()] ?? whole;
    const code =
      ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
  });

/**
 * Whether the HTML refers to the file (`files/<name>`), as written or through
 * character references the browser decodes: a false "unused" would delete a
 * file the page shows.
 */
export const usesFile = (html: string, name: string) =>
  html.includes(`files/${name}`) || decoded(html).includes(`files/${name}`);

type ChatRow = { page_id: string; chat_kind: Chat["kind"]; chat_id: string };

type Row = {
  id: string;
  project_id: string;
  title: string;
  html: string;
  revision: number;
  ticket_id: string | null;
  ticket_key: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

const fileOf = (r: FileRow, html: string): PageFile => ({
  name: r.name,
  type: r.type,
  size: r.size,
  url: `/api/files/${r.file_id}`,
  attachedAt: r.attached_at,
  used: usesFile(html, r.name),
});

const pageOf = (r: Row, chats: Chat[], files: FileRow[]): Page => ({
  id: r.id,
  projectId: r.project_id,
  title: r.title,
  html: r.html,
  revision: r.revision,
  ticket: r.ticket_id && r.ticket_key ? { id: r.ticket_id, key: r.ticket_key } : null,
  chats,
  files: files.map((f) => fileOf(f, r.html)),
  createdBy: r.created_by,
  updatedBy: r.updated_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function pagesStore(db: DatabaseSync) {
  const chatsOf = (pageIds: readonly string[]): Map<string, Chat[]> => {
    const out = new Map<string, Chat[]>();
    if (pageIds.length === 0) return out;
    const rows = db
      .prepare(
        `SELECT page_id, chat_kind, chat_id FROM pages_chats
         WHERE page_id IN (${pageIds.map(() => "?").join(", ")}) ORDER BY linked_at, rowid`,
      )
      .all(...pageIds) as ChatRow[];
    for (const r of rows) {
      const list = out.get(r.page_id) ?? [];
      list.push({ kind: r.chat_kind, id: r.chat_id });
      out.set(r.page_id, list);
    }
    return out;
  };
  const filesOf = (pageIds: readonly string[]): Map<string, FileRow[]> => {
    const out = new Map<string, FileRow[]>();
    if (pageIds.length === 0) return out;
    const rows = db
      .prepare(
        `SELECT * FROM pages_files WHERE page_id IN (${pageIds.map(() => "?").join(", ")})
         ORDER BY attached_at, name`,
      )
      .all(...pageIds) as FileRow[];
    for (const r of rows) out.set(r.page_id, [...(out.get(r.page_id) ?? []), r]);
    return out;
  };
  const pagesOf = (rows: Row[]): Page[] => {
    const chats = new Map<string, Chat[]>();
    const files = new Map<string, FileRow[]>();
    // SQLite takes at most a few hundred parameters at once.
    for (let i = 0; i < rows.length; i += 200) {
      const ids = rows.slice(i, i + 200).map((r) => r.id);
      for (const [k, v] of chatsOf(ids)) chats.set(k, v);
      for (const [k, v] of filesOf(ids)) files.set(k, v);
    }
    return rows.map((r) => pageOf(r, chats.get(r.id) ?? [], files.get(r.id) ?? []));
  };
  return {
    insert(page: Page) {
      db.prepare(
        `INSERT INTO pages_pages (id, project_id, title, html, revision, ticket_id, ticket_key,
           created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        page.id,
        page.projectId,
        page.title,
        page.html,
        page.revision,
        page.ticket?.id ?? null,
        page.ticket?.key ?? null,
        page.createdBy,
        page.updatedBy,
        page.createdAt,
        page.updatedAt,
      );
    },
    save(page: Page) {
      db.prepare(
        `UPDATE pages_pages SET title = ?, html = ?, revision = ?, ticket_id = ?, ticket_key = ?,
           updated_by = ?, updated_at = ? WHERE id = ?`,
      ).run(
        page.title,
        page.html,
        page.revision,
        page.ticket?.id ?? null,
        page.ticket?.key ?? null,
        page.updatedBy,
        page.updatedAt,
        page.id,
      );
    },
    /** The page, when it is in this project. */
    get(projectId: string, id: string): Page | undefined {
      const row = db
        .prepare("SELECT * FROM pages_pages WHERE id = ? AND project_id = ?")
        .get(id, projectId) as Row | undefined;
      return row && pagesOf([row])[0];
    },
    /** The page, in whichever project. */
    byId(id: string): Page | undefined {
      const row = db.prepare("SELECT * FROM pages_pages WHERE id = ?").get(id) as Row | undefined;
      return row && pagesOf([row])[0];
    },
    /** The project's pages (optionally one ticket's), the latest change first. */
    list(projectId: string, ticketId?: string): Page[] {
      const rows = (
        ticketId === undefined
          ? db
              .prepare(
                "SELECT * FROM pages_pages WHERE project_id = ? ORDER BY updated_at DESC, id",
              )
              .all(projectId)
          : db
              .prepare(
                `SELECT * FROM pages_pages WHERE project_id = ? AND ticket_id = ?
               ORDER BY updated_at DESC, id`,
              )
              .all(projectId, ticketId)
      ) as Row[];
      return pagesOf(rows);
    },
    /** Every page linked to the ticket. */
    ofTicket(ticketId: string): Page[] {
      return pagesOf(
        db.prepare("SELECT * FROM pages_pages WHERE ticket_id = ?").all(ticketId) as Row[],
      );
    },
    delete(id: string) {
      db.prepare("DELETE FROM pages_pages WHERE id = ?").run(id);
      db.prepare("DELETE FROM pages_chats WHERE page_id = ?").run(id);
      db.prepare("DELETE FROM pages_files WHERE page_id = ?").run(id);
    },
    /** Notes a stored file on the page, replacing one of that name. */
    putFile(
      pageId: string,
      file: { name: string; id: string; type: string; size: number },
      at: string,
    ) {
      db.prepare(
        `INSERT OR REPLACE INTO pages_files (page_id, name, file_id, type, size, attached_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(pageId, file.name, file.id, file.type, file.size, at);
    },
    /** Drops a file from the page; false when it had none of that name. */
    dropFile(pageId: string, name: string): boolean {
      const r = db
        .prepare("DELETE FROM pages_files WHERE page_id = ? AND name = ?")
        .run(pageId, name);
      return Number(r.changes) > 0;
    },
    /** Links the page to the chat; false when it was linked already. */
    link(pageId: string, chat: Chat, at: string): boolean {
      const r = db
        .prepare(
          `INSERT OR IGNORE INTO pages_chats (page_id, chat_kind, chat_id, linked_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(pageId, chat.kind, chat.id, at);
      return Number(r.changes) > 0;
    },
    /** Unlinks the page from the chat; false when it wasn't linked. */
    unlink(pageId: string, chat: Chat): boolean {
      const r = db
        .prepare("DELETE FROM pages_chats WHERE page_id = ? AND chat_kind = ? AND chat_id = ?")
        .run(pageId, chat.kind, chat.id);
      return Number(r.changes) > 0;
    },
    /** The ids of the pages linked to the chat. */
    ofChat(chat: Chat): string[] {
      return (
        db
          .prepare("SELECT page_id FROM pages_chats WHERE chat_kind = ? AND chat_id = ?")
          .all(chat.kind, chat.id) as { page_id: string }[]
      ).map((r) => r.page_id);
    },
    /** What the chat last got of the page; undefined when it isn't linked there. */
    sent(pageId: string, chat: Chat): { revision: number | null; text: string | null } | undefined {
      const row = db
        .prepare(
          `SELECT sent_revision, sent_text FROM pages_chats
           WHERE page_id = ? AND chat_kind = ? AND chat_id = ?`,
        )
        .get(pageId, chat.kind, chat.id) as
        | { sent_revision: number | null; sent_text: string | null }
        | undefined;
      return row && { revision: row.sent_revision, text: row.sent_text };
    },
    /** Notes what a linked chat got; nothing for a chat the page isn't linked to. */
    recordSent(pageId: string, chat: Chat, revision: number, text: string) {
      db.prepare(
        `UPDATE pages_chats SET sent_revision = ?, sent_text = ?
         WHERE page_id = ? AND chat_kind = ? AND chat_id = ?`,
      ).run(revision, text, pageId, chat.kind, chat.id);
    },
    /** Deletes the project's pages; returns their ids. */
    deleteProject(projectId: string): string[] {
      const ids = (
        db.prepare("SELECT id FROM pages_pages WHERE project_id = ?").all(projectId) as {
          id: string;
        }[]
      ).map((r) => r.id);
      db.prepare("DELETE FROM pages_pages WHERE project_id = ?").run(projectId);
      for (const id of ids) {
        db.prepare("DELETE FROM pages_chats WHERE page_id = ?").run(id);
        db.prepare("DELETE FROM pages_files WHERE page_id = ?").run(id);
      }
      return ids;
    },
  };
}
