// Connections (connectors.md 10, 11, 13.1): the person's configured instance
// of a kind, a Linear workspace with its key or one Custom command. Making,
// changing and removing one, giving its secret and asking for its targets are
// the user's alone (`agents: false`); a secret goes to core's store under the
// connection's id (ADR 0001) and comes back out of no verb.

import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { Connection, Kind, SetupValues, Target } from "../contract.ts";
import { ConnectorError, type Connector, type SetupValue } from "../engine/kind.ts";
import { createEnrichStore } from "../engine/enrich-store.ts";
import { createStore, type ConnectionRow } from "../engine/store.ts";
import type { Sync } from "../engine/sync.ts";

export const connectionId = z
  .string()
  .min(1)
  .max(128)
  .describe("The connection's id, as connectors.connections lists it.");

const secret = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .describe("The connection's secret (a Linear personal API key), as the source showed it once.");

/** A kind's setup values checked against its fields: known names, the right types, required ones given. */
function setupValues(kind: Connector, values: Record<string, SetupValue>) {
  const out: Record<string, SetupValue> = {};
  for (const field of kind.setup) {
    if (field.type === "secret") continue;
    const v = values[field.name];
    const empty = v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (field.required) throw new VerbFailure(`${field.label} is needed`);
      continue;
    }
    const ok =
      field.type === "boolean"
        ? typeof v === "boolean"
        : field.type === "args"
          ? Array.isArray(v) && v.length <= 50 && v.every((a) => a.length <= 1000)
          : typeof v === "string" && v.length <= 1000 && !/[\n\r]/.test(v);
    if (!ok) throw new VerbFailure(`${field.label} isn't a valid ${field.type}`);
    if (field.type === "path" && !isAbsolute(v as string))
      throw new VerbFailure(`${field.label} must be a full path (it starts with /)`);
    if (field.type === "choice" && !field.choices?.some((c) => c.value === v))
      throw new VerbFailure(
        `${field.label} takes ${field.choices?.map((c) => c.value).join(", ") ?? "nothing"}`,
      );
    out[field.name] = v;
  }
  const unknown = Object.keys(values).find((name) => !kind.setup.some((f) => f.name === name));
  if (unknown) throw new VerbFailure(`${kind.label} has no setup value "${unknown}"`);
  return out;
}

/**
 * Checks a connection's values (and secret) with its source, then stores it:
 * what `check` taught, the rule and writes, the pin. A failure stores nothing.
 */
async function checkAndSave(
  sync: Sync,
  ctx: VerbContext,
  input: {
    kind: Connector;
    id?: string;
    label?: string;
    values: Record<string, SetupValue>;
    secret?: string;
    keepSecret?: boolean;
    /** Keep the pin the connection has (a new key, a new name): only add and a confirm take a new one. */
    keepPin?: boolean;
  },
): Promise<ConnectionRow> {
  const store = createStore(ctx.db);
  const kind = input.kind;
  let held: { reveal: () => string } | null = input.secret ? { reveal: () => input.secret! } : null;
  if (!held && input.keepSecret && input.id) held = await ctx.secrets!.read(input.id);
  const needs = kind.setup.some((f) => f.type === "secret" && f.required);
  if (needs && !held) throw new VerbFailure(`${kind.label} needs its key`);
  const draft = { id: input.id ?? "new", values: input.values, learned: {} };
  let checked: Awaited<ReturnType<Connector["check"]>>;
  try {
    checked = await kind.check(sync.connWith(draft, held));
  } catch (error) {
    if (error instanceof ConnectorError) throw new VerbFailure(error.message);
    throw error;
  }
  const own = (checked.id ?? "").toLowerCase().replace(/[^a-z0-9-]/g, "");
  const id =
    input.id ??
    (own ? `${kind.kind}-${own}`.slice(0, 100) : `${kind.kind}-${randomUUID().slice(0, 8)}`);
  const conn = sync.connWith({ id, values: input.values, learned: checked.learned ?? {} }, held);
  // The pin is taken from what was just checked, so it confirms the file as it is now.
  const before = input.id ? store.connection(input.id) : undefined;
  const pin =
    input.keepPin && before ? before.pin : kind.fingerprint ? await kind.fingerprint(conn) : null;
  if (input.secret) {
    // Kept first: a store that refuses leaves no connection behind that has no key.
    try {
      await ctx.secrets!.set(id, input.secret);
    } catch (error) {
      throw new VerbFailure(
        `dev-hub couldn't keep the key: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  store.saveConnection({
    id,
    kind: kind.kind,
    label:
      (input.label ?? store.connection(id)?.label ?? checked.name ?? kind.label)
        .trim()
        .slice(0, 100) || kind.label,
    values: input.values,
    learned: checked.learned ?? {},
    account: checked.account.slice(0, 200),
    canWrite: checked.canWrite,
    writes: kind.writes(conn),
    rule: kind.rule(conn),
    hasSecret: held !== null,
    pin,
    checkedAt: new Date(sync.now()).toISOString(),
  });
  sync.publishConnection(ctx, id);
  sync.reset(id);
  return store.connection(id)!;
}

async function targetsOf(sync: Sync, id: string) {
  return (await sync.targets(id)).map((t) => ({
    id: t.id,
    key: t.key,
    name: t.name,
    states: t.mapped.map((s) => ({ name: s.name, slug: s.slug, category: s.category })),
  }));
}

export const kinds = (sync: Sync) =>
  defineVerb({
    name: "connectors.kinds",
    scope: "free",
    risk: "read",
    description:
      "The kinds of ticket source dev-hub can connect to (linear, custom) with each kind's " +
      "setup fields as data: what Settings, Data connectors asks for to add a connection. " +
      "Reads only.",
    input: z.object({}),
    output: z.object({ kinds: z.array(Kind).describe("Every kind dev-hub has.") }),
    run: async () => ({
      kinds: sync.kinds().map((k) => ({ kind: k.kind, label: k.label, setup: k.setup })),
    }),
  });

export const connections = (sync: Sync) =>
  defineVerb({
    name: "connectors.connections",
    scope: "free",
    risk: "read",
    description:
      "Lists the connections the user made: each one's kind, name, the account its credential " +
      "acts as, whether it works (ok, its key refused or unreadable, a Custom command changed " +
      "since it was set), its entry rule fields and what it can write, and how many projects " +
      "follow it. Never a secret. Reads only.",
    input: z.object({}),
    output: z.object({ connections: z.array(Connection).describe("By name.") }),
    run: async (_input, ctx) => {
      const store = createStore(ctx.db);
      return { connections: store.connections().map((c) => sync.connectionItem(store, c)) };
    },
  });

export const add = (sync: Sync) =>
  defineVerb({
    name: "connectors.add",
    scope: "free",
    risk: "write",
    agents: false,
    secret: ["secret"],
    description:
      "The user's alone: makes a connection of a kind from its setup values and its secret " +
      "(a Linear personal API key; a Custom command takes none), checked with the source " +
      "first; a refusal stores nothing. A Linear key for a workspace dev-hub already holds " +
      "replaces that connection's key, and its links sync again at once. Returns the " +
      "connection and the targets it can follow, never the secret. Emits connectors.connection.",
    input: z.object({
      kind: z.string().min(1).describe("The kind, as connectors.kinds lists it."),
      label: z
        .string()
        .trim()
        .max(100)
        .optional()
        .describe("Its name; the source's own when left out."),
      values: SetupValues.default({}).describe("The kind's setup values, by field name."),
      secret: secret.optional(),
    }),
    output: z.object({
      connection: Connection.describe("The connection as stored."),
      targets: z.array(Target).describe("What a project may follow through it, with its states."),
    }),
    run: async (input, ctx) => {
      const kind = sync.kindOf(input.kind);
      const values = setupValues(kind, input.values);
      const row = await checkAndSave(sync, ctx, {
        kind,
        values,
        ...(input.label ? { label: input.label } : {}),
        ...(input.secret ? { secret: input.secret } : {}),
      });
      const store = createStore(ctx.db);
      const connection = sync.connectionItem(store, row);
      return {
        connection,
        // A command that only fills fields (an enrichment) may list no targets.
        targets: connection.enriches
          ? await targetsOf(sync, row.id).catch(() => [])
          : await targetsOf(sync, row.id),
      };
    },
  });

export const edit = (sync: Sync) =>
  defineVerb({
    name: "connectors.edit",
    scope: "free",
    risk: "write",
    agents: false,
    description:
      "The user's alone: changes a connection's name or setup values (its secret stays; " +
      "connectors.setSecret replaces it), checked with the source first. For a Custom " +
      "connection this also confirms its command file as it is now, so a command that " +
      "changed since it was set runs again. Its links sync again at once. Emits " +
      "connectors.connection.",
    input: z.object({
      id: connectionId,
      label: z.string().trim().max(100).optional().describe("Its new name."),
      values: SetupValues.optional().describe(
        "All its setup values; left as they are when not given.",
      ),
    }),
    output: z.object({ connection: Connection.describe("The connection as stored.") }),
    run: async (input, ctx) => {
      const store = createStore(ctx.db);
      const row = store.connection(input.id);
      if (!row) throw new VerbFailure(`there is no connection ${input.id}`);
      const kind = sync.kindOf(row.kind);
      const saved = await checkAndSave(sync, ctx, {
        kind,
        id: row.id,
        values: input.values ? setupValues(kind, input.values) : row.values,
        keepSecret: row.hasSecret,
        // A new name alone confirms nothing; an edit of the values, or none at all, is the Confirm.
        keepPin: input.label !== undefined && input.values === undefined,
        ...(input.label ? { label: input.label } : {}),
      });
      return { connection: sync.connectionItem(store, saved) };
    },
  });

export const setSecret = (sync: Sync) =>
  defineVerb({
    name: "connectors.setSecret",
    scope: "free",
    risk: "write",
    agents: false,
    secret: ["secret"],
    description:
      "The user's alone: replaces a connection's secret (a Linear key), checked with the " +
      "source first; links stopped by a refused key sync again at once. Never returns the " +
      "secret. Emits connectors.connection.",
    input: z.object({ id: connectionId, secret }),
    output: z.object({ connection: Connection.describe("The connection as stored.") }),
    run: async (input, ctx) => {
      const store = createStore(ctx.db);
      const row = store.connection(input.id);
      if (!row) throw new VerbFailure(`there is no connection ${input.id}`);
      const saved = await checkAndSave(sync, ctx, {
        kind: sync.kindOf(row.kind),
        id: row.id,
        values: row.values,
        secret: input.secret,
        keepPin: true,
      });
      return { connection: sync.connectionItem(store, saved) };
    },
  });

export const remove = (sync: Sync) =>
  defineVerb({
    name: "connectors.remove",
    scope: "free",
    risk: "write",
    agents: false,
    description:
      "The user's alone: removes a connection and its secret from dev-hub. Refused while a " +
      "project follows it (unlink those first). Nothing changes in the source; a key stays " +
      "valid there until the user revokes it. Emits connectors.connectionRemoved.",
    input: z.object({ id: connectionId }),
    output: z.object({ removed: z.boolean().describe("Whether dev-hub held the connection.") }),
    run: async ({ id }, ctx) => {
      const store = createStore(ctx.db);
      if (!store.connection(id)) return { removed: false };
      const using = store.links(id);
      if (using.length > 0) {
        throw new VerbFailure(
          `${using.length} project${using.length === 1 ? " follows" : "s follow"} this ` +
            `connection (${using.map((l) => l.projectId).join(", ")}); unlink them first`,
        );
      }
      const enriching = createEnrichStore(ctx.db).ofConnection(id);
      if (enriching.length > 0) {
        throw new VerbFailure(
          `${enriching.length} project${enriching.length === 1 ? "" : "s"} use this ` +
            `connection as an enrichment (${enriching.map((e) => e.projectId).join(", ")}); ` +
            "remove those first",
        );
      }
      await ctx.secrets!.delete(id);
      store.removeConnection(id);
      ctx.emit({ type: "connectors.connectionRemoved", id });
      sync.arm();
      return { removed: true };
    },
  });

export const targets = (sync: Sync) =>
  defineVerb({
    name: "connectors.targets",
    scope: "free",
    risk: "read",
    agents: false,
    description:
      "The user's alone: asks a connection's source now for what a project may follow (a " +
      "Linear team, or what a Custom command lists), each with its states in order and the " +
      "dev-hub state name each corresponds to. For choosing a target to link. Reads only.",
    input: z.object({ connectionId }),
    output: z.object({ targets: z.array(Target).describe("As the source lists them.") }),
    run: async ({ connectionId: id }, ctx) => {
      if (!createStore(ctx.db).connection(id))
        throw new VerbFailure(`there is no connection ${id}`);
      return { targets: await targetsOf(sync, id) };
    },
  });
