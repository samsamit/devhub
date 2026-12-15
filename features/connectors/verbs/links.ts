// A project's link (connectors.md 4, 13.2): one project following one target
// of one connection, with its entry rule and agents switch. Linking, changing
// the rule and unlinking are the user's alone; listing, "Sync now" and the
// detached counts are open to agents.

import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { Link } from "../contract.ts";
import type { SetupField } from "../engine/kind.ts";
import { createStore } from "../engine/store.ts";
import type { Sync } from "../engine/sync.ts";
import { connectionId } from "./connections.ts";

export const projectId = z.string().min(1).describe("The dev-hub project's id (projects.list).");

const agentsWrite = z
  .boolean()
  .describe(
    "Whether agents (the lead, a ticket's sessions) may change synced tickets' source parts " +
      "(title, state, description, comments) in the source, under the connection's account. " +
      "Off by default.",
  );

const rule = z
  .record(z.string(), z.union([z.string().max(100), z.boolean(), z.null()]))
  .describe(
    "The entry rule, by the connection's rule fields (connectors.connections lists them; " +
      'Linear: { "whose": "me" | "anyone", "label": a label name or null }). Which of the ' +
      "target's open records enter; one that entered stays, whatever changes later.",
  );

/** A rule checked against the connection's rule fields: known names, choices, required ones; empty left out. */
function ruleOf(fields: readonly SetupField[], input: Record<string, string | boolean | null>) {
  const out: Record<string, string | boolean> = {};
  for (const field of fields) {
    const v = input[field.name];
    const value = typeof v === "string" ? v.trim() : v;
    if (value === undefined || value === null || value === "") {
      if (field.required) throw new VerbFailure(`the rule needs ${field.label}`);
      continue;
    }
    if (field.type === "choice" && !field.choices?.some((c) => c.value === value))
      throw new VerbFailure(
        `${field.label} takes ${field.choices?.map((c) => c.value).join(", ") ?? "nothing"}`,
      );
    if (field.type === "boolean" ? typeof value !== "boolean" : typeof value !== "string")
      throw new VerbFailure(`${field.label} isn't a valid ${field.type}`);
    out[field.name] = value;
  }
  const unknown = Object.keys(input).find((n) => !fields.some((f) => f.name === n));
  if (unknown) throw new VerbFailure(`the rule has no field "${unknown}"`);
  return out;
}

async function projectExists(ctx: VerbContext, id: string): Promise<void> {
  const { projects } = (await ctx.call!("projects.list", { includeHidden: true })) as {
    projects: { id: string }[];
  };
  if (!projects.some((p) => p.id === id)) {
    throw new VerbFailure(`there is no project with id "${id}"`);
  }
}

async function itemOf(sync: Sync, ctx: VerbContext, id: string): Promise<Link> {
  const item = await sync.item(ctx, id);
  if (!item) throw new VerbFailure(`project ${id} isn't linked to a ticket source`);
  return item;
}

export const link = (sync: Sync) =>
  defineVerb({
    name: "connectors.link",
    scope: { project: "projectId" },
    risk: "write",
    agents: false,
    description:
      "The user's alone: links a project to one target of a connection (a Linear team, or what " +
      "a Custom command lists). The target's open records the entry rule takes come in as " +
      "tickets of the project at once, and from then on dev-hub asks the source for what " +
      "changed (every minute for Linear; Custom at its interval). A synced ticket shows the " +
      "source's key (ENG-123); its title, state and description are the source's: an edit in " +
      "dev-hub is made there first where the source takes it, and agents may make one only " +
      "with agentsWrite on (off by default). Its state is the project's state named like the " +
      "source's (In Review is in_review): the link lists the target's states the project " +
      "lacks, which hub.customise can add. A project has at most one link; a target whose " +
      "key is T is refused (its keys would read as local ones). Emits connectors.link and " +
      "tickets.upserted. Returns the link after its first sync.",
    input: z.object({
      projectId,
      connectionId,
      target: z.string().min(1).describe("The target's id, as connectors.targets lists it."),
      rule: rule.default({}),
      agentsWrite: agentsWrite.default(false),
    }),
    output: z.object({ link: Link.describe("The link after its first sync.") }),
    run: async (input, ctx) => {
      await projectExists(ctx, input.projectId);
      const store = createStore(ctx.db);
      if (store.link(input.projectId)) {
        throw new VerbFailure(
          "this project already has a ticket source; change its rule with " +
            "connectors.configure, or unlink it first",
        );
      }
      const row = store.connection(input.connectionId);
      if (!row) throw new VerbFailure(`there is no connection ${input.connectionId}`);
      const values = ruleOf(row.rule, input.rule);
      const target = (await sync.targets(input.connectionId)).find((t) => t.id === input.target);
      if (!target) throw new VerbFailure("the connection can't see that target");
      if (target.key.toUpperCase() === "T") {
        throw new VerbFailure(
          `${target.name}'s key is T, so its records would read as dev-hub's own T- keys`,
        );
      }
      // Asked of the source meanwhile: someone may have linked it in another window.
      if (store.link(input.projectId)) throw new VerbFailure("this project was linked meanwhile");
      store.addLink(
        {
          projectId: input.projectId,
          connectionId: row.id,
          target: target.id,
          targetKey: target.key.slice(0, 40),
          targetName: target.name.slice(0, 200),
          rule: values,
          agentsWrite: input.agentsWrite,
        },
        new Date(sync.now()).toISOString(),
      );
      store.saveStates(input.projectId, target.mapped);
      sync.publishConnection(ctx, row.id);
      await sync.linked(input.projectId);
      return { link: await itemOf(sync, ctx, input.projectId) };
    },
  });

export const configure = (sync: Sync) =>
  defineVerb({
    name: "connectors.configure",
    scope: { project: "projectId" },
    risk: "write",
    agents: false,
    description:
      "The user's alone: changes a linked project's entry rule (left as it is when not given), " +
      "and whether agents may write to the source (agentsWrite; left as it is when not given). " +
      "A wider rule brings the open records it now takes in at once; a narrower one removes " +
      "no ticket. Emits connectors.link. Returns the link.",
    input: z.object({ projectId, rule: rule.optional(), agentsWrite: agentsWrite.optional() }),
    output: z.object({ link: Link.describe("The link as it is now.") }),
    run: async (input, ctx) => {
      const store = createStore(ctx.db);
      const current = store.link(input.projectId);
      const row = current && store.connection(current.connectionId);
      if (!current || !row) {
        throw new VerbFailure(`project ${input.projectId} isn't linked to a ticket source`);
      }
      if (input.rule) store.setRule(input.projectId, ruleOf(row.rule, input.rule));
      if (input.agentsWrite !== undefined) store.setAgentsWrite(input.projectId, input.agentsWrite);
      await sync.configured(input.projectId);
      return { link: await itemOf(sync, ctx, input.projectId) };
    },
  });

export const unlink = (sync: Sync) =>
  defineVerb({
    name: "connectors.unlink",
    scope: { project: "projectId" },
    risk: "write",
    agents: false,
    description:
      "The user's alone: stops syncing a project with its source. Its synced tickets stay, " +
      "detached: each keeps its key, URL, sessions and rooms, says it is no longer kept in " +
      "step, and is edited in dev-hub from then on. Its unsent edits stay, for the person to " +
      "drop (or to go out after linking the same connection again). Deletes nothing, here or " +
      "in the source; the connection stays (connectors.remove removes it). Emits " +
      "tickets.upserted and connectors.unlinked.",
    input: z.object({ projectId }),
    output: z.object({ unlinked: z.boolean().describe("Whether the project was linked.") }),
    run: async ({ projectId: id }, ctx) => {
      const store = createStore(ctx.db);
      const current = store.link(id);
      if (!current) return { unlinked: false };
      await sync.unlink(id);
      sync.publishConnection(ctx, current.connectionId);
      return { unlinked: true };
    },
  });

export const links = (sync: Sync) =>
  defineVerb({
    name: "connectors.links",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "Lists projects' ticket source links, or one project's: the connection and target, the " +
      "entry rule, when it last synced, why it isn't syncing (in plain words, with when it " +
      "tries again), how many tickets are in step and how many detached, the target's states " +
      "and those the project's structure lacks. Reads only; asks the source nothing.",
    input: z.object({ projectId: projectId.optional().describe("Only this project's.") }),
    output: z.object({ links: z.array(Link).describe("In the order they were made.") }),
    run: async (input, ctx) => {
      const rows = createStore(ctx.db)
        .links()
        .filter((l) => input.projectId === undefined || l.projectId === input.projectId);
      const items: Link[] = [];
      for (const row of rows) {
        const item = await sync.item(ctx, row.projectId);
        if (item) items.push(item);
      }
      return { links: items };
    },
  });

export const syncNow = (sync: Sync) =>
  defineVerb({
    name: "connectors.sync",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Syncs a linked project with its source now, instead of at the next interval: what " +
      "changed arrives as tickets.upserted. Refused within 5 seconds of the last sync. A " +
      "failure (the key refused, a rate limit, no network) is on the returned link's error, " +
      "not thrown. Returns the link.",
    input: z.object({ projectId }),
    output: z.object({ link: Link.describe("The link after this sync.") }),
    run: async ({ projectId: id }, ctx) => {
      if (!createStore(ctx.db).link(id)) {
        throw new VerbFailure(`project ${id} isn't linked to a ticket source`);
      }
      await sync.syncNow(id);
      return { link: await itemOf(sync, ctx, id) };
    },
  });

export const detached = defineVerb({
  name: "connectors.detached",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "How many of a project's tickets were synced with a source and are detached now, per " +
    "target key: linking that target of the same connection again brings them back in step, " +
    "and the source's values then replace what was edited here since. Reads only.",
  input: z.object({ projectId }),
  output: z.object({
    targets: z
      .record(z.string(), z.number().int())
      .describe("Target key (ENG) → how many detached tickets came from it."),
  }),
  run: async ({ projectId: id }, ctx) => ({ targets: createStore(ctx.db).detached(id) }),
});
