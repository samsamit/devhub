// Custom as a kind (connectors.md 9): the person's own command, run as their
// `claude` wrapper is (D22). Only the person sets it: every verb that takes a
// command is `agents: false`, and its file is pinned by its hash (the engine
// stops the connection when `fingerprint` no longer matches).

import { fingerprintCommand } from "@dev-hub/core";
import { tmpdir } from "node:os";
import type { z } from "zod";
import {
  ConnectorError,
  type Conn,
  type Connector,
  type Link,
  type SetupField,
  type SourceRecord,
} from "../../engine/kind.ts";
import { catalogueFromSamples } from "../../engine/mapping.ts";
import {
  Check,
  CommentSchema,
  CommentsSchema,
  Describe,
  EnrichSchema,
  GetSchema,
  PageSchema,
  PushSchema,
  RecordSchema,
  Targets,
} from "./protocol.ts";
import { runCommand } from "./runner.ts";

const MINUTE = 60_000;
const ENTRY_COMMENTS = 20;

/** A record the command gave that doesn't fit is skipped; how many were, per connection. */
const readRecords = (raw: unknown[]) => {
  const records: SourceRecord[] = [];
  let skipped = 0;
  for (const r of raw) {
    const ok = RecordSchema.safeParse(r);
    // A key that reads as a local one (T-12) would make tickets refuse the whole batch.
    if (ok.success && !/^t-\d+$/i.test(ok.data.key ?? "")) records.push(ok.data as SourceRecord);
    else skipped += 1;
  }
  return { records, skipped };
};

export function createCustomKind(options: { timeoutMs?: number } = {}): Connector {
  async function ask<S extends z.ZodType>(
    conn: Conn,
    verb: string,
    schema: S,
    input: Record<string, unknown> = {},
  ): Promise<z.infer<S>> {
    const command = conn.values.command;
    if (typeof command !== "string") throw new ConnectorError("source", "no command is set");
    const args = Array.isArray(conn.values.args) ? conn.values.args : [];
    const secret = (await conn.secret())?.reveal();
    const out = await runCommand({
      command,
      args,
      verb,
      input: {
        settings: { ...conn.values },
        ...(secret ? { secret } : {}),
        ...input,
      },
      connection: conn.id,
      // A connection being checked before it is stored has no folder of its own yet.
      folder: conn.id === "new" ? tmpdir() : conn.folder,
      ...(secret ? { secret } : {}),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
    const checked = schema.safeParse(out);
    if (!checked.success) {
      const where = checked.error.issues[0]?.path.join(".") || "its shape";
      throw new ConnectorError("source", `the command's answer to ${verb} doesn't fit (${where})`);
    }
    return checked.data;
  }

  const describe = (conn: Conn) => conn.learned.describe as Describe | undefined;
  const linkInput = (link: Link) => ({ link: { target: link.target, rule: link.rule } });

  const kind: Connector = {
    kind: "custom",
    label: "Custom",
    setup: [
      {
        name: "command",
        label: "Command",
        type: "path",
        required: true,
        help: "The full path of an executable file; dev-hub runs it with the verb last, JSON in and out.",
      },
      { name: "args", label: "Arguments", type: "args", help: "Fixed arguments, before the verb." },
      {
        name: "interval",
        label: "Ask for changes every",
        type: "choice",
        choices: [
          { value: "1", label: "1 minute" },
          { value: "5", label: "5 minutes" },
          { value: "15", label: "15 minutes" },
        ],
      },
      {
        name: "secret",
        label: "Secret (optional)",
        type: "secret",
        help: "Handed to the command on standard input only.",
      },
    ],
    interval: (conn) => {
      const minutes = Number(conn.values.interval ?? "5");
      return ([1, 5, 15].includes(minutes) ? minutes : 5) * MINUTE;
    },
    rule: (conn) => (describe(conn)?.rule ?? []) as SetupField[],
    writes: (conn) => {
      const d = describe(conn);
      return d ? [...d.writes, ...(d.comments ? ["comments"] : [])] : [];
    },

    /** `describe`, then `check`: what it is, then whom it acts as. */
    async check(conn) {
      const d = await ask(conn, "describe", Describe);
      const c = await ask({ ...conn, learned: { describe: d } }, "check", Check);
      return {
        account: c.account,
        canWrite: c.canWrite,
        ...(c.note ? { note: c.note } : {}),
        name: d.label,
        learned: { describe: d },
      };
    },

    async targets(conn) {
      return (await ask(conn, "targets", Targets)).targets;
    },

    async changed(conn, link, cursor, page) {
      const p = await ask(conn, "changed", PageSchema, { ...linkInput(link), cursor, page });
      const { records, skipped } = readRecords(p.records);
      return {
        records,
        next: p.next,
        cursor: p.cursor,
        ...(p.complete !== undefined ? { complete: p.complete } : {}),
        ...(skipped > 0 ? { skipped } : {}),
      };
    },

    async get(conn, link, ids) {
      const got = await ask(conn, "get", GetSchema, { ...linkInput(link), ids });
      const { records } = readRecords(got.records);
      // Only what the command said it lacks is missing: a record it answered unreadably is not.
      const lacks = new Set(got.missing);
      return { records, missing: ids.filter((id) => lacks.has(id)) };
    },

    /** The first page of a first read, the rule's open records first, else the target's open ones. */
    async samples(conn, link, count) {
      const { records } = await kind.changed(conn, link, null, null);
      const open = records.filter((r) => r.state.category === "open" && !r.gone);
      const matching = open.filter((r) => r.matches);
      return matching.length > 0
        ? { records: matching.slice(0, count), fallback: false }
        : { records: open.slice(0, count), fallback: open.length > 0 };
    },

    catalogue: (conn, _link, samples) => describe(conn)?.catalogue ?? catalogueFromSamples(samples),

    /** The command's file and every argument that names a file (`node script.mjs`), hashed together. */
    async fingerprint(conn) {
      const command = conn.values.command;
      if (typeof command !== "string") return "";
      const args = Array.isArray(conn.values.args) ? conn.values.args : [];
      try {
        return await fingerprintCommand(command, args);
      } catch (error) {
        throw new ConnectorError("source", (error as Error).message);
      }
    },

    async push(conn, link, id, change) {
      const out = await ask(conn, "push", PushSchema, { ...linkInput(link), id, change });
      const { records } = readRecords([out.record]);
      if (!records[0])
        throw new ConnectorError("source", "the command's answer to push doesn't fit");
      return records[0];
    },

    enriches: (conn) => describe(conn)?.enriches === true,

    async enrich(conn, ticket) {
      return (await ask(conn, "enrich", EnrichSchema, { ticket })).values;
    },

    comments: {
      // Whether a command honours the comment's id is unknown: a network failure isn't retried.
      idempotent: false,
      async changed(conn, link, cursor) {
        const comments: z.infer<typeof CommentsSchema>["comments"] = [];
        let page: string | null = null;
        for (let n = 0; n < 200; n++) {
          const c: z.infer<typeof CommentsSchema> = await ask(conn, "comments", CommentsSchema, {
            ...linkInput(link),
            cursor,
            page,
          });
          comments.push(...c.comments);
          if (!c.next) return { comments, next: null, cursor: c.cursor };
          page = c.next;
        }
        throw new ConnectorError("source", "the command returned too many pages of comments");
      },
      async of(conn, link, ids) {
        const c = await ask(conn, "comments", CommentsSchema, {
          ...linkInput(link),
          cursor: null,
          page: null,
        });
        const wanted = new Set(ids);
        const comments = ids.flatMap((id) =>
          c.comments
            .filter((x) => x.record === id && wanted.has(x.record))
            .toSorted((a, b) => b.at.localeCompare(a.at))
            .slice(0, ENTRY_COMMENTS),
        );
        return { comments, cursor: c.cursor ?? "" };
      },
      async create(conn, link, id, body, commentId) {
        return (
          await ask(conn, "comment", CommentSchema, { ...linkInput(link), id, body, commentId })
        ).comment;
      },
    },
  };
  return kind;
}
