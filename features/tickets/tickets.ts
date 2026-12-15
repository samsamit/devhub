// What the tickets verbs share: reaching other features through their verbs
// (D8: projects for a folder, harness for the plans folder, sessions for the
// sessions, core's hub.customisations for the structure in force), finding a
// ticket in a project, checking field values against the structure, and the
// ticket's event. Every check and await runs before a verb writes; the write
// itself is one synchronous store call (spec 2.3).

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { ticketBlock, type Thread } from "./block.ts";
import type { Author, LinkInfo, Ticket, TicketsEvent } from "./contract.ts";
import { checkLink, CONTROL, describeLink, type LinkPlaces } from "./links.ts";
import { createTicketsStore, type TicketsStore } from "./store.ts";
import {
  DEFAULT_STRUCTURE,
  fieldValue,
  optionsOf,
  structureOfItem,
  type AddedField,
  threadOf,
  type FieldDef,
  type Structure,
} from "./structure.ts";

/**
 * The verbs a ticket's sessions get bound (spec 4.2): the writes with
 * projectId, ticketId and `by`; tickets.get with its project and its own
 * ticket as the default (`ownTicketId`), so the session reads its own ticket
 * with no ids and the project's other tickets by key, and no other project's.
 */
export const BOUND_VERBS = ["tickets.get", "tickets.setFields", "tickets.comment"] as const;

/** The bound read of a ticket's session. */
export const readBinding = (projectId: string, ticketId: string) => ({
  verb: "tickets.get" as const,
  bind: { projectId, ownTicketId: ticketId },
});

/** The bindings of one link: its key is `by` (a read takes no `by`). */
export const bindingsOf = (projectId: string, ticketId: string, by: string) =>
  BOUND_VERBS.map((verb) =>
    verb === "tickets.get"
      ? readBinding(projectId, ticketId)
      : { verb, bind: { projectId, ticketId, by } },
  );

/**
 * Longest values a field takes. A markdown value is measured as JSON, the way
 * it travels in tickets.get, so a whole ticket with its brief stays under the
 * 60,000 characters an agent's tool answer keeps (features/sessions/hub-tools.ts).
 */
export const MARKDOWN_MAX = 30_000;
export const LINK_MAX = 2_000;
export const TEXT_MAX = 500;

/** Control characters but tab, newline and carriage return: JSON would grow them sixfold. */
// oxlint-disable-next-line no-control-regex
export const MARKDOWN_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export const projectId = z.string().min(1).describe("The project (an id from projects.list).");
export const ticketRef = z
  .string()
  .min(1)
  .describe(
    "The ticket: its id, or its key in the project (T-12, or its source's key such as " +
      "ENG-123), in any case.",
  );
export const by = z
  .string()
  .min(1)
  .optional()
  .describe("The link key of the session writing; dev-hub fills it in. Omit it.");

/** Calls another feature's verb (D8). */
export async function call<T>(ctx: VerbContext, name: string, input: unknown): Promise<T> {
  if (!ctx.call) throw new Error("tickets needs ctx.call to reach other features");
  return (await ctx.call(name, input)) as T;
}

/**
 * The structure in force in a project: its `structure` customisation, asked
 * of core. A context without core's verb (a bare test) reads the default.
 */
export async function structureOf(ctx: VerbContext, project: string): Promise<Structure> {
  if (!ctx.verb?.("hub.customisations")) return DEFAULT_STRUCTURE;
  const { customisations } = await call<{
    customisations: { document: unknown; added?: AddedField[] }[];
  }>(ctx, "hub.customisations", { project, feature: "tickets", name: "structure" });
  return structureOfItem(customisations[0]);
}

/**
 * The store, reading the tickets of these projects with their structures in
 * force, asked first so that the store's calls stay synchronous (spec 2.3).
 * Reading a ticket of another project is a bug, so it throws.
 */
export async function storeFor(
  ctx: VerbContext,
  projectIds: Iterable<string>,
): Promise<TicketsStore> {
  const ids = [...new Set(projectIds)];
  const structures = new Map(
    await Promise.all(ids.map(async (id) => [id, await structureOf(ctx, id)] as const)),
  );
  return createTicketsStore(ctx.db, (id) => {
    const structure = structures.get(id);
    if (!structure) throw new Error(`tickets read project ${id} without its structure`);
    return structure;
  });
}

/** One project's store and its structure. */
export async function projectStore(
  ctx: VerbContext,
  project: string,
): Promise<{ store: TicketsStore; structure: Structure }> {
  const structure = await structureOf(ctx, project);
  return { store: createTicketsStore(ctx.db, () => structure), structure };
}

/** The store for what reads no ticket: links, keys and which project a ticket is in. */
export const linksStore = (ctx: VerbContext) =>
  createTicketsStore(ctx.db, (id) => {
    throw new Error(`tickets read project ${id} without its structure`);
  });

/**
 * The same call as the user, on the calling session's behalf: how tickets
 * binds its own verbs, narrowed to one ticket, into a session (spec 4.2).
 * The session carries on, so a session the lead starts records the lead as
 * its startedBy.
 */
export const asUser = (ctx: VerbContext): VerbContext =>
  ctx.as?.("user", ctx.session ? { session: ctx.session } : {}) ?? { ...ctx, caller: "user" };

export const emit = (ctx: VerbContext, event: TicketsEvent) => ctx.emit(event);

export const upserted = (ctx: VerbContext, ticket: Ticket) =>
  emit(ctx, { type: "tickets.upserted", ticket });

/** Emits a ticket again as it reads now (a link dropped, the structure changed). */
export async function republish(ctx: VerbContext, ticketIds: Iterable<string>): Promise<void> {
  const ids = [...ticketIds];
  const raw = linksStore(ctx);
  const projects = ids.map((id) => raw.projectOf(id)).filter((p) => p !== undefined);
  const store = await storeFor(ctx, projects);
  for (const id of ids) {
    const ticket = store.get(id);
    if (ticket) upserted(ctx, ticket);
  }
}

/** The ticket, checked to be in the project the call names (its scope field). */
export function ticketIn(store: TicketsStore, project: string, ref: string): Ticket {
  const ticket = store.find(project, ref);
  if (!ticket) throw new VerbFailure(`there is no ticket "${ref}" in project ${project}`);
  return ticket;
}

/** What a write changes of a source's parts (docs/specs/linear.md, slice 2). */
export type SourceChange = {
  title?: string;
  state?: string;
  fields?: Record<string, string | null>;
  comment?: string;
};

/** What `<feature>.push` answers: for a comment, the source's id for it and the text it holds. */
export type Pushed = { comment?: { externalId: string; text: string } };

/**
 * A live source's parts are changed in the source first (docs/specs/linear.md
 * 1, 6 and slice 2): tickets calls `<source.feature>.push` as the user, saying
 * who writes, and the source makes the edit there and adopts its answer, so
 * tickets writes nothing of those parts itself. A part the source doesn't let
 * dev-hub write is refused, saying where to change it; with the source's
 * feature off, every change to its parts is. A local or detached ticket, or a
 * change naming none of the source's parts, passes: undefined.
 */
export async function pushToSource(
  ctx: VerbContext,
  ticket: Ticket,
  change: SourceChange,
  /** Who writes, when authorOf(ctx) isn't the answer: a trigger's comment. */
  by?: Author,
): Promise<Pushed | undefined> {
  const source = ticket.source;
  const parts = [
    ...(change.title !== undefined ? ["title"] : []),
    ...(change.state !== undefined ? ["state"] : []),
    ...Object.keys(change.fields ?? {}),
    ...(change.comment !== undefined ? ["comments"] : []),
  ];
  if (!source?.live || parts.length === 0) return undefined;
  const list = parts.join(", ");
  const readOnly = parts.filter((p) => !source.writes.includes(p));
  if (readOnly.length > 0) {
    throw new VerbFailure(
      `${ticket.key} is kept in step with ${source.label}, which owns its ` +
        `${readOnly.join(", ")}: change ${readOnly.length === 1 ? "it" : "them"} in ` +
        `${source.label}${source.url ? ` (${source.url})` : ""} and dev-hub shows the change ` +
        "within about a minute. " +
        "Its other fields are edited here.",
    );
  }
  const verb = `${source.feature}.push`;
  if (!ctx.verb?.(verb)) {
    throw new VerbFailure(
      `${ticket.key}'s ${list} ${parts.length === 1 ? "is" : "are"} ${source.label}'s; switch ` +
        `the ${source.feature} feature on to change ${parts.length === 1 ? "it" : "them"}`,
    );
  }
  const fields = Object.keys(change.fields ?? {});
  const who = by ?? (await authorOf(ctx));
  return call<Pushed>(asUser(ctx), verb, {
    projectId: ticket.projectId,
    ticketId: ticket.id,
    change,
    // What the ticket showed: for a live source's parts, what it last received from there.
    before: {
      title: ticket.title,
      state: ticket.state,
      fields: Object.fromEntries(fields.map((name) => [name, ticket.fields[name] ?? null])),
    },
    author: who.kind === "trigger" ? { kind: "trigger", title: who.name } : who,
  });
}

/** A bound call's key must still be on one of the ticket's links. */
export function checkKey(
  store: TicketsStore,
  ticketId: string,
  key: string | undefined,
  label: string,
  what: string,
) {
  if (key !== undefined && !store.hasKey(ticketId, key)) {
    throw new VerbFailure(
      `this session is no longer linked to ticket ${label}, so it can't ${what}`,
    );
  }
}

/** A project's folder, asked of projects.list. */
export async function projectPath(ctx: VerbContext, id: string): Promise<string> {
  const { projects } = await call<{ projects: { id: string; path: string }[] }>(
    ctx,
    "projects.list",
    { includeHidden: true },
  );
  const project = projects.find((p) => p.id === id);
  if (!project) throw new VerbFailure(`there is no project with id "${id}"`);
  return project.path;
}

/**
 * Claude Code's plans folder for a project: its `plansDirectory` setting
 * (relative to the project folder), read through harness.settings when the
 * harness runs; else `plans` in the user's Claude folder, where Claude Code's
 * own default puts it: the default provider's config folder (sessions.providers,
 * docs/specs/providers.md), else CLAUDE_CONFIG_DIR, else ~/.claude.
 */
export async function plansDir(ctx: VerbContext, id: string, project: string): Promise<string> {
  const fallback = join(await claudeFolder(ctx), "plans");
  if (!ctx.verb?.("harness.settings")) return fallback;
  try {
    const { settings } = await call<{ settings: { key: string; value: unknown }[] }>(
      ctx,
      "harness.settings",
      { projectId: id },
    );
    const value = settings.find((s) => s.key === "plansDirectory")?.value;
    return typeof value === "string" && value.trim() !== "" ? resolve(project, value) : fallback;
  } catch {
    return fallback;
  }
}

/** The Claude folder a session started now would use: the default provider's config folder. */
async function claudeFolder(ctx: VerbContext): Promise<string> {
  const own = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  if (!ctx.verb?.("sessions.providers")) return own;
  try {
    const { providers } = await call<{
      providers: { directory: string | null; default: boolean }[];
    }>(ctx, "sessions.providers", {});
    return providers.find((p) => p.default)?.directory || own;
  } catch {
    return own;
  }
}

export async function linkPlaces(ctx: VerbContext, id: string): Promise<LinkPlaces> {
  const project = await projectPath(ctx, id);
  return { project, plans: await plansDir(ctx, id, project) };
}

/** A markdown value (a field's or a comment's): tabs and newlines, no other control characters. */
export function checkMarkdown(name: string, value: string, max: number, measure = false) {
  if (MARKDOWN_CONTROL.test(value)) {
    throw new VerbFailure(`${name} holds control characters; only tabs and newlines may`);
  }
  if ((measure ? JSON.stringify(value).length : value.length) > max) {
    throw new VerbFailure(`${name} is longer than ${measure ? "about " : ""}${max} characters`);
  }
}

/**
 * Field values checked against the structure in force: each name must be a
 * field, each value fit its type; a value of only spaces clears the field
 * (null). A comment thread takes no value: comments go through
 * tickets.comment. Link values come back as they are stored, choices trimmed.
 * A field a feature provides is refused unless `provider` names that feature
 * (tickets.provide, provided-fields.md 3). `cache` keeps the project's link
 * places across calls that check many tickets' values.
 */
export async function checkFields(
  ctx: VerbContext,
  project: string,
  structure: Structure,
  values: Readonly<Record<string, string | null>>,
  provider?: string,
  cache: { places?: LinkPlaces } = {},
): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = Object.create(null);
  for (const [name, raw] of Object.entries(values)) {
    const field = structure.fields.find((f) => f.name === name);
    if (!field) {
      const names = structure.fields.map((f) => f.name).join(", ");
      throw new VerbFailure(`there is no field "${name}"; the fields are ${names || "none"}`);
    }
    if (field.type === "comments") {
      throw new VerbFailure(
        `${name} is a comment thread; add to it with tickets.comment, one comment at a time`,
      );
    }
    if (field.provider !== provider) throw new VerbFailure(providedRefusal(field));
    const value = raw === null || raw.trim() === "" ? null : raw;
    if (value === null) {
      out[name] = null;
    } else if (field.type === "markdown") {
      checkMarkdown(name, value, MARKDOWN_MAX, true);
      out[name] = value;
    } else if (field.type === "text") {
      if (CONTROL.test(value))
        throw new VerbFailure(`${name} is one line, without control characters`);
      if (value.length > TEXT_MAX)
        throw new VerbFailure(`${name} is longer than ${TEXT_MAX} characters`);
      out[name] = value;
    } else if (field.type === "choice") {
      const options = optionsOf(field);
      if (!options.includes(value.trim())) {
        throw new VerbFailure(
          `${name} is one of: ${options.join(", ") || "(no options yet)"}; not "${value.trim()}"`,
        );
      }
      out[name] = value.trim();
    } else {
      if (value.length > LINK_MAX) {
        throw new VerbFailure(`${name} is longer than ${LINK_MAX} characters`);
      }
      cache.places ??= await linkPlaces(ctx, project);
      out[name] = checkLink(value, cache.places);
    }
  }
  return out;
}

/** Why a field is refused to anyone but its provider (or a provider's to a project field). */
export const providedRefusal = (field: FieldDef) =>
  field.provider
    ? `${field.name} is provided by ${field.provider}, which alone writes it; it can't be set here`
    : `${field.name} is the project's own field, which no feature provides`;

/** How each link field of a ticket resolves now. */
export async function linksOf(
  ctx: VerbContext,
  ticket: Ticket,
  structure: Structure,
): Promise<Record<string, LinkInfo>> {
  const links = structure.fields.filter(
    (f) => f.type === "link" && fieldValue(ticket.fields, f.name),
  );
  if (links.length === 0) return {};
  const places = await linkPlaces(ctx, ticket.projectId);
  return Object.fromEntries(
    links.map((f) => [f.name, describeLink(fieldValue(ticket.fields, f.name)!, places)]),
  );
}

/** How many of a thread's latest comments the block carries (spec 3.1). */
export const BLOCK_COMMENTS = 3;

/**
 * The ticket block without the person's message, with its links resolved
 * now and its thread's last comments read now.
 */
export async function briefOf(
  ctx: VerbContext,
  store: TicketsStore,
  structure: Structure,
  ticket: Ticket,
): Promise<{ brief: string; links: Record<string, LinkInfo> }> {
  const links = await linksOf(ctx, ticket, structure);
  // After the await: the latest comments, read in one synchronous step.
  const thread: Thread | undefined = threadOf(structure)
    ? {
        comments: store.comments(ticket.id, { limit: BLOCK_COMMENTS }).comments,
        total: store.get(ticket.id)?.commentCount ?? ticket.commentCount,
      }
    : undefined;
  return { brief: ticketBlock(ticket, structure, links, thread), links };
}

/**
 * Who is posting, from the call (spec 3.1): the user is the person; an agent
 * on the lead's session is the lead; on another dev-hub session, that
 * session with its title now; with no session, an agent outside dev-hub's.
 */
export async function authorOf(ctx: VerbContext): Promise<Author> {
  if (ctx.caller !== "agent") return { kind: "person" };
  const session = ctx.session;
  if (!session) return { kind: "agent" };
  if (ctx.verb?.("lead.visible")) {
    try {
      const { lead } = await call<{ lead: { sessionId: string | null } | null }>(
        ctx,
        "lead.visible",
        {},
      );
      if (lead?.sessionId === session) return { kind: "lead" };
    } catch {
      // No lead to ask: the session is an ordinary one.
    }
  }
  let title = "";
  try {
    const { sessions } = await call<{ sessions: { id: string; title: string }[] }>(
      ctx,
      "sessions.list",
      {},
    );
    title = sessions.find((s) => s.id === session)?.title ?? "";
  } catch {
    // The title is a courtesy; the id says who.
  }
  return { kind: "session", sessionId: session, title };
}
