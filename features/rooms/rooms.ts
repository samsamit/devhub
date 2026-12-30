// Rooms (agent teams, D10): reading roles from the library, binding the lead,
// and delivering addressed messages as turns with the loop guard and Claude's
// usage limit. Other features are reached only through their verbs (D8):
// harness (roles), sessions (members' sessions, the account), lead (its session).

import { randomUUID } from "node:crypto";
import {
  VerbFailure,
  type AgentEntry,
  type AgentMakeup,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import {
  ALL,
  DEV_HUB,
  LEAD,
  ROOM_CONTRACT,
  USER,
  type Delivery,
  type Message,
  type Role,
  type Room,
  type RosterCandidate,
} from "./contract.ts";
import type { NewFile, NewImage } from "@dev-hub/core/pure";
import { outgoing } from "./attachments.ts";
import { briefSource } from "./session-brief.ts";
import { createRoomsStore, type RoomsStore } from "./store.ts";
import type { RoomsEvent } from "./contract.ts";

/** The verb rooms binds into every member's session, and the lead's. */
export const POST_VERB = "rooms.post";

/** What members call nearly all the time: loaded in full at the start, tool search finds the rest. */
const MEMBER_UP_FRONT = [POST_VERB, "rooms.messages", "pages.get"];

/** Calls another feature's verb (D8). */
export async function call<T>(ctx: VerbContext, name: string, input: unknown): Promise<T> {
  if (!ctx.call) throw new Error("rooms needs ctx.call to reach other features");
  return (await ctx.call(name, input)) as T;
}

export const emit = (ctx: VerbContext, event: RoomsEvent) => ctx.emit(event);

/** The room, checked to be in the project the call names (its scope field). */
export function roomIn(store: RoomsStore, projectId: string, roomId: string): Room {
  const room = store.get(roomId);
  if (!room || room.projectId !== projectId) {
    throw new VerbFailure(`there is no room "${roomId}" in project ${projectId}`);
  }
  return room;
}

// ---- Roles ----------------------------------------------------------------

/** Fields of an agent file a room never passes on (spec 5.4). */
const IGNORED_FIELDS = ["permissionMode", "hooks", "mcpServers"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** A frontmatter tool list: Claude Code takes "Read, Grep" or a YAML list. */
function toolList(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  const items = Array.isArray(value)
    ? value.filter((t): t is string => typeof t === "string")
    : typeof value === "string"
      ? value.split(",")
      : [];
  const tools = items.map((t) => t.trim()).filter(Boolean);
  return tools.length > 0 ? tools : null;
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/** A role as an agent file defines it, with what keeps it out of a room. */
export function roleFromFile(
  file: { name: string; description: string | null; path: string; problems: string[] },
  frontmatter: Record<string, unknown> | null,
  body: string,
): Role & { prompt: string } {
  const fm = frontmatter ?? {};
  const problems = [...file.problems];
  const mode = fm.systemPrompt ?? "replace";
  if (mode !== "replace" && mode !== "append") {
    problems.push(`systemPrompt is ${JSON.stringify(mode)}; use replace or append`);
  }
  const model = text(fm.model);
  const effort = text(fm.effort);
  if (effort && !EFFORTS.includes(effort)) {
    problems.push(`effort "${effort}" isn't one of ${EFFORTS.join(", ")}`);
  }
  if (body.trim() === "") problems.push("the file has no prompt after its frontmatter");
  return {
    name: file.name,
    description: file.description,
    systemPrompt: mode === "append" ? "append" : "replace",
    tools: toolList(fm.tools),
    disallowedTools: toolList(fm.disallowedTools),
    // "inherit" is Claude Code's word for the session's own model.
    model: model === "inherit" ? null : model,
    effort: effort && EFFORTS.includes(effort) ? effort : null,
    ignored: IGNORED_FIELDS.filter((f) => fm[f] !== undefined),
    problems,
    path: file.path,
    prompt: body.trim(),
  };
}

type HarnessFile = {
  kind: string;
  name: string;
  description: string | null;
  path: string;
  problems: string[];
};

type ListedFile = HarnessFile & { scope: string };
type PluginDir = { name: string; path: string };

/** Where a role's agent file lives: dev-hub's library or the project's personal one. */
type RoleScope = "library" | "personal";
/** The libraries a role comes from: dev-hub's and the project's personal one, never `.claude`. */
const ROLE_SCOPES: readonly string[] = ["library", "personal"] satisfies RoleScope[];

/**
 * The key of a role's dev-hub agent, whose tool switches its members get: a
 * library role's name, the same in every project; a personal role's name with
 * its project, since every project's personal library names its agents
 * `personal:<agent>` and each is an agent of its own.
 */
export const roleKey = (scope: string, name: string, projectId: string) =>
  scope === "personal" ? `${name}@${projectId}` : name;

const LIBRARY_GROUP = "dev-hub's library";
const personalGroup = (project: string) => `Personal library: ${project}`;

/**
 * The roles as dev-hub agents whose tools the user switches (Settings'
 * Agents): dev-hub's library's, then each project's personal library's, by
 * the key a member's session carries (`roleKey`): read on and write off by
 * default. Only the names and descriptions are read, from the libraries' own
 * folders.
 */
export async function roleAgents(ctx: VerbContext): Promise<AgentEntry[]> {
  const entry = (file: ListedFile, projectId: string | null, group: string): AgentEntry => ({
    key: projectId ? roleKey(file.scope, file.name, projectId) : file.name,
    title: file.name,
    description: file.description ?? "A role a room's members run as.",
    group,
    defaults: "read" as const,
    makeup: (ctx: VerbContext) => roleMakeup(ctx, file, projectId),
  });
  // Each part on its own: one that fails leaves the other listed.
  const library = async () => {
    if (!ctx.verb?.("harness.pluginFiles")) return [];
    const { files } = await call<{ files: HarnessFile[] }>(ctx, "harness.pluginFiles", {});
    return files
      .filter((f) => f.kind === "agent")
      .map((f) => entry({ ...f, scope: "library" }, null, LIBRARY_GROUP));
  };
  const personal = async () => {
    if (!ctx.verb?.("library.plugins") || !ctx.verb("harness.pluginFiles")) return [];
    const { projects } = await call<{ projects: { id: string; name: string; path: string }[] }>(
      ctx,
      "projects.list",
      { includeHidden: true },
    );
    const named = (name: string) => projects.filter((p) => p.name === name).length;
    const perProject = await Promise.all(
      projects.map(async (project) => {
        // Only a personal library already made: listing never creates one. One project that
        // can't be read (its folder gone) leaves the others listed.
        try {
          const { plugins } = await call<{ plugins: (PluginDir & { place: string })[] }>(
            ctx,
            "library.plugins",
            { projectId: project.id, existing: true },
          );
          const own = plugins.find((p) => p.place === "personal");
          if (!own) return [];
          const { files } = await call<{ files: HarnessFile[] }>(ctx, "harness.pluginFiles", {
            plugin: { name: own.name, path: own.path },
          });
          // Two projects of one name: the folder tells their groups apart.
          const group = personalGroup(
            named(project.name) > 1 ? `${project.name} (${project.path})` : project.name,
          );
          return files
            .filter((f) => f.kind === "agent")
            .map((f) => entry({ ...f, scope: "personal" }, project.id, group));
        } catch {
          return [];
        }
      }),
    );
    return perProject.flat();
  };
  const settled = await Promise.allSettled([library(), personal()]);
  for (const part of settled)
    if (part.status === "rejected") console.error("rooms: couldn't list some roles", part.reason);
  const agents = settled.flatMap((part) => (part.status === "fulfilled" ? part.value : []));
  return agents;
}

export type RoleFile = Role & { prompt: string; key: string };

/** One library agent file as a role, read as a project loads it (harness.read needs one). */
async function readRole(ctx: VerbContext, projectId: string, file: ListedFile): Promise<RoleFile> {
  const key = roleKey(file.scope, file.name, projectId);
  try {
    const read = await call<{ frontmatter: Record<string, unknown> | null; body: string }>(
      ctx,
      "harness.read",
      { projectId, path: file.path },
    );
    return { ...roleFromFile(file, read.frontmatter, read.body), key };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { ...roleFromFile({ ...file, problems: [...file.problems, why] }, null, ""), key };
  }
}

/**
 * The agents of dev-hub's library and of the project's personal library as
 * roles (harness.list in the room's project, then harness.read each). Empty
 * while the harness or the library is off.
 */
export async function readRoster(ctx: VerbContext, projectId: string): Promise<RoleFile[]> {
  if (!ctx.verb?.("harness.list") || !ctx.verb("harness.read")) return [];
  const { files } = await call<{ files: ListedFile[] }>(ctx, "harness.list", { projectId });
  const agents = files.filter((f) => f.kind === "agent" && ROLE_SCOPES.includes(f.scope));
  return Promise.all(agents.map((file) => readRole(ctx, projectId, file)));
}

/** The verbs rooms reaches hiring by (docs/specs/hiring.md); absent while hiring is off. */
export const HIRING = { list: "hiring.list", get: "hiring.get", hire: "hiring.hire" };

export type CandidateOut = {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  status: "waiting" | "hired" | "declined";
  revision: number;
  hiresAs: string;
  hiredAs: string | null;
  asks: { field: string }[];
};

/** The project's waiting candidates a proposal may name as members; none while hiring is off. */
export async function readCandidates(
  ctx: VerbContext,
  projectId: string,
): Promise<RosterCandidate[]> {
  if (!ctx.verb?.(HIRING.list)) return [];
  const { candidates } = await call<{ candidates: CandidateOut[] }>(ctx, HIRING.list, {
    projectId,
    status: "waiting",
  });
  return candidates.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    hiredAs: c.hiresAs,
    revision: c.revision,
    asks: c.asks.map((a) => a.field),
  }));
}

/**
 * One candidate in the project, through hiring.get; refused while hiring is
 * off, and for a waiting candidate that would change an agent already hired:
 * a change needs its diff, which the person sees in Hirings, not in a room.
 */
export async function readCandidate(
  ctx: VerbContext,
  projectId: string,
  candidateId: string,
): Promise<CandidateOut> {
  if (!ctx.verb?.(HIRING.get)) {
    throw new VerbFailure("hiring is off, so a room can't name a candidate; name a hired role");
  }
  const { candidate, current } = await call<{
    candidate: CandidateOut;
    current: { path: string } | null;
  }>(ctx, HIRING.get, { projectId, candidateId });
  if (candidate.status === "waiting" && current) {
    throw new VerbFailure(
      `the candidate ${candidate.name} changes ${candidate.hiresAs}, hired already; hire the ` +
        "change in Hirings first (it shows the diff), then name the role",
    );
  }
  return candidate;
}

/**
 * How a member starts as its role: the part of sessions.start's input the
 * role decides (its prompt, systemPrompt, tools, model and effort, and
 * rooms.post bound to the room and the member's key), with the verbs members
 * use all the time loaded up front. rooms starts
 * every member with it and a role's make-up describes it, so the two can't
 * drift apart.
 */
export function memberStart(
  role: RoleFile,
  member: string,
  binding: { projectId: string; roomId: string; from: string },
) {
  return {
    ...(role.model ? { model: role.model } : {}),
    ...(role.effort ? { effort: role.effort } : {}),
    role: {
      name: member,
      ...(role.description ? { description: role.description } : {}),
      prompt: role.prompt,
      systemPrompt: role.systemPrompt,
      ...(role.tools ? { tools: role.tools } : {}),
      ...(role.disallowedTools ? { disallowedTools: role.disallowedTools } : {}),
      upFront: MEMBER_UP_FRONT,
      // The role's key: the member gets the tools the user's switches for that role leave on.
      agent: role.key,
    },
    boundVerbs: [{ verb: POST_VERB, bind: binding }],
    // The lead is the person's one contact: a member asks it, never the person (room-one-chat.md).
    contact: "permissions" as const,
  };
}

/**
 * What a role is made of as a room's member (`hub.agentMakeup`): its file's
 * prompt, and what sessions says a session started with `memberStart` is
 * launched with. A personal role's file is read in its project; a library
 * role's as the first project loads it, since the library is the same in every
 * project.
 */
async function roleMakeup(
  ctx: VerbContext,
  file: ListedFile,
  projectId: string | null,
): Promise<AgentMakeup> {
  let readIn = projectId;
  if (!readIn) {
    const { projects } = await call<{ projects: { id: string }[] }>(ctx, "projects.list", {
      includeHidden: true,
    });
    readIn = projects[0]?.id ?? null;
  }
  if (!readIn) {
    throw new VerbFailure("a role's file is read as a project loads it: add a project first");
  }
  const role = await readRole(ctx, readIn, file);
  if (role.prompt === "") {
    throw new VerbFailure(`${file.name} has no prompt to show: ${role.problems.join("; ")}`);
  }
  // A member's name and room differ per room; the fields bound are the same in each.
  const start = memberStart(role, "member", { projectId: "", roomId: "", from: "" });
  const made = await call<
    Omit<AgentMakeup, "prompt" | "firstMessage" | "notes"> & {
      systemPrompt: { mode: "append" | "replace"; text: string };
    }
  >(ctx, "sessions.makeup", start);
  return {
    prompt: {
      mode: made.systemPrompt.mode,
      // The text sessions would launch it with: the file's body, as memberStart passed it.
      parts: [
        { title: "Role file", source: role.path, text: made.systemPrompt.text },
        // After the role's prompt, built at each launch from the room's and ticket's records.
        {
          title: "Session brief",
          source:
            "Written by dev-hub at each launch and resume: the member's name, role and room, " +
            "and its ticket when the room is linked to one (shown in the session's Brief)",
          text: null,
        },
      ],
    },
    // The join brief a room starts each member with: the room contract reaches it there.
    firstMessage: joinBriefParts(),
    tools: made.tools,
    builtIn: made.builtIn,
    model: made.model,
    effort: made.effort,
    notes: [
      "Shown as a member of a room: rooms.post is bound to its room and its own name, and " +
        "its tools reach only the room's project.",
      "A member is a session in the room's project, so it also loads that project's and your " +
        "own Claude Code setup (CLAUDE.md, skills, subagents, MCP servers) and dev-hub's " +
        "library. This page lists only its dev-hub tools and Claude Code's built-in ones.",
      ...(role.ignored.length > 0
        ? [`A room never passes on this file's ${role.ignored.join(", ")}.`]
        : []),
      ...(role.problems.length > 0
        ? [`It can't join a room until this is fixed: ${role.problems.join("; ")}.`]
        : []),
    ],
  };
}

// ---- The lead ---------------------------------------------------------------

/** The verb that starts a room's own lead (docs/specs/room-lead.md); absent while the lead is off. */
export const ROOM_LEAD_VERB = "lead.startRoomLead";

/** The main lead's current chat (lead.visible), or null with the lead off or not started. */
export async function leadSession(ctx: VerbContext): Promise<string | null> {
  if (!ctx.verb?.("lead.visible")) return null;
  try {
    const out = await call<{ lead: { sessionId: string | null } | null }>(ctx, "lead.visible", {});
    return out.lead?.sessionId ?? null;
  } catch {
    return null;
  }
}

// ---- Briefs -----------------------------------------------------------------

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The room's last messages as a paragraph of a brief, or "" when it has none. */
function recentLines(store: RoomsStore, room: Room): string {
  const recent = store.recent(room.id, 5);
  if (recent.length === 0) return "";
  return (
    "The last messages in the room:\n" +
    recent.map((m) => `- ${m.from} → ${m.to}: ${cut(m.text, 300)}`).join("\n")
  );
}

/** What separates the paragraphs of a brief. */
const PARAGRAPH = "\n\n";

function memberLines(room: Room, roles: Map<string, { description: string | null }>): string {
  const members = room.members.filter((m) => !m.removedAt);
  if (!members.some((m) => m.name !== LEAD)) {
    return (
      `- ${LEAD}: the room's lead, a dev-hub lead session of the room's own\n` +
      "No other members yet: the room's lead adds them as the work needs them."
    );
  }
  return members
    .map((m) =>
      m.name === LEAD
        ? `- ${LEAD}: the room's lead, a dev-hub lead session of the room's own`
        : `- ${m.name}: ${roles.get(m.role)?.description ?? m.role}`,
    )
    .join("\n");
}

type BriefPart = AgentMakeup["firstMessage"][number];

/**
 * The parts of a member's join brief, in order: who it is in which room, the
 * room contract, and the room's last messages. For a member joining a room
 * (`at`) each part carries its text, and `joinBrief` joins them. Without a
 * room, for a role's make-up, a part written anew for each room has no text,
 * only a line on what it holds; the contract is the same text either way.
 */
export function joinBriefParts(at?: {
  store: RoomsStore;
  room: Room;
  name: string;
  roles: Map<string, { description: string | null }>;
}): BriefPart[] {
  const recent = at ? recentLines(at.store, at.room) : null;
  const part = at?.room.members.find((m) => m.name === at.name)?.part;
  return [
    {
      title: "The room",
      source:
        "Written for each room: the member's name, the room's goal, its own part when it was " +
        "given one, and the members",
      text: at
        ? `You are ${at.name} in the dev-hub room "${at.room.title}" (room ${at.room.id}).\n\n` +
          `The room's goal:\n${at.room.goal}\n\n` +
          (part ? `Your part:\n${part}\n\n` : "") +
          `Its members:\n${memberLines(at.room, at.roles)}\n` +
          "The user (the person) reads the whole log and may post too. The room's lead is " +
          "their one contact: write to `user` only to answer the user's own message to you."
        : null,
    },
    { title: "Room contract", source: "The same in every room", text: ROOM_CONTRACT },
    ...(recent === ""
      ? []
      : [
          {
            title: "Last messages",
            source: "Written for each room: its last five messages, when it has any",
            text: recent,
          },
        ]),
  ];
}

/** A member's first prompt: written by dev-hub, no model call (spec 5.2). */
export function joinBrief(
  store: RoomsStore,
  room: Room,
  name: string,
  roles: Map<string, { description: string | null }>,
): string {
  return joinBriefParts({ store, room, name, roles })
    .map((part) => part.text)
    .join(PARAGRAPH);
}

/**
 * At start-up: every session of a room not closed gets rooms.sessionBrief
 * named (sessions.setBrief replaces the same verb, so this is idempotent),
 * so rooms opened before briefs (T-63) get theirs from the next launch, and
 * its contact (room-one-chat.md 3.2: the lead asks, members only ask for
 * permissions), so rooms opened before T-81 follow the lead rule. In rooms'
 * own context, on whose OK the room runs. A failure is logged and skipped.
 */
export async function nameBriefs(ctx: VerbContext): Promise<void> {
  if (!ctx.verb?.("sessions.setBrief")) return;
  const user = ctx.as?.("user") ?? ctx;
  const store = createRoomsStore(ctx.db);
  const rooms = store.list().filter((r) => r.status === "open" || r.status === "paused");
  if (rooms.length === 0) return;
  // Sessions the person deleted have nothing to name.
  const { sessions } = await call<{ sessions: { id: string }[] }>(user, "sessions.list", {});
  const there = new Set(sessions.map((s) => s.id));
  for (const room of rooms) {
    for (const m of room.members) {
      if (!m.sessionId || !there.has(m.sessionId)) continue;
      // A `lead` member still the main lead (it couldn't move) is the person's own chat.
      if (m.name === LEAD && !store.hasKey(room.id, LEAD)) continue;
      await call(user, "sessions.setBrief", {
        id: m.sessionId,
        ...briefSource(room.projectId, room.id, m.name),
      }).catch((error: unknown) =>
        console.error(`dev-hub: rooms couldn't name ${m.sessionId}'s brief`, error),
      );
      // A removed member's session answers only the person (roomChanged gave it `all`).
      if (m.removedAt || !ctx.verb("sessions.setContact")) continue;
      await call(user, "sessions.setContact", {
        id: m.sessionId,
        contact: m.name === LEAD ? "asks" : "permissions",
      }).catch((error: unknown) =>
        console.error(`dev-hub: rooms couldn't set ${m.sessionId}'s contact`, error),
      );
    }
  }
}

// ---- Moving a room's lead (docs/specs/room-lead.md 5) ------------------------

/** How much of the log a moved room's lead starts with, newest kept. */
const SEED_MAX = 30_000;
const SEED_MESSAGE_MAX = 1500;

/**
 * The first message of a room lead that takes over from the main lead: its
 * join brief without the last-messages part, the room's log (newest kept,
 * cut to fit), and which messages to `lead` since its last post wait for an
 * answer. Those still waiting reach it as turns of their own after this one.
 */
export function takeOverBrief(
  store: RoomsStore,
  room: Room,
  roles: Map<string, { description: string | null }>,
): string {
  const parts = joinBriefParts({ store, room, name: LEAD, roles }).filter(
    (p) => p.title !== "Last messages",
  );
  const log = store.messages(room.id, 0, 100_000);
  const lines: string[] = [];
  let size = 0;
  for (const m of log.toReversed()) {
    const line = `#${m.seq} ${m.from} → ${m.to}: ${cut(m.text, SEED_MESSAGE_MAX)}`;
    if (size + line.length > SEED_MAX) break;
    lines.unshift(line);
    size += line.length + 1;
  }
  const lastPost = log.findLast((m) => m.from === LEAD)?.seq ?? 0;
  const open = log
    .filter(
      (m) =>
        m.seq > lastPost && m.recipients[LEAD] !== undefined && m.recipients[LEAD] !== "waiting",
    )
    .map((m) => `#${m.seq}`);
  const head =
    "[dev-hub] Until now the main lead was this room's member `lead`, in its own chat. From " +
    "here on you are `lead`: the room's messages to `lead` come to you, and the main lead " +
    "posts as `main-lead`.";
  const logText =
    lines.length === 0
      ? "The room has no messages yet."
      : `The room's log${lines.length < log.length ? ` (its last ${lines.length} messages; rooms_messages reads the rest)` : ""}:\n` +
        lines.join("\n");
  const answer =
    open.length > 0
      ? `Messages to lead since its last post, to answer now: ${open.join(", ")}.`
      : "No message to lead waits for an answer from before.";
  return [head, ...parts.map((p) => p.text), logText, answer].join(PARAGRAPH);
}

/**
 * At start-up: each open or paused room whose `lead` member is the main lead
 * (joined before room leads, so with no key) gets a room lead of its own,
 * seeded with the log, before waiting messages are delivered. Done as the
 * user, on whose OK the room runs with the lead (lead.startRoomLead and
 * sessions.bind are theirs). A room whose lead can't move keeps its member,
 * and messages to it stay undelivered.
 */
export async function moveLeads(ctx: VerbContext): Promise<void> {
  if (!ctx.verb?.(ROOM_LEAD_VERB)) return;
  const user = ctx.as?.("user") ?? ctx;
  const store = createRoomsStore(ctx.db);
  for (const room of store.list()) {
    if (room.status !== "open" && room.status !== "paused") continue;
    if (!room.members.some((m) => m.name === LEAD) || store.hasKey(room.id, LEAD)) continue;
    let sessionId: string | null = null;
    let joined = false;
    try {
      sessionId = (
        await call<{ sessionId: string }>(user, ROOM_LEAD_VERB, {
          projectId: room.projectId,
          roomId: room.id,
          title: room.title,
        })
      ).sessionId;
      const key = randomUUID();
      await call(user, "sessions.bind", {
        id: sessionId,
        verb: POST_VERB,
        bind: { projectId: room.projectId, roomId: room.id, from: key },
      });
      await call(user, "sessions.setBrief", {
        id: sessionId,
        ...briefSource(room.projectId, room.id, LEAD),
      });
      await call(user, "sessions.setContact", { id: sessionId, contact: "asks" });
      store.join(room.id, LEAD, sessionId, key);
      joined = true;
      const moved = store.get(room.id)!;
      emit(ctx, { type: "rooms.upserted", room: moved });
      const roles = await readRoster(user, room.projectId).catch(() => []);
      await call(user, "sessions.send", {
        id: sessionId,
        text: takeOverBrief(store, moved, new Map(roles.map((r) => [r.name, r]))),
        from: "dev-hub",
      });
    } catch (error) {
      console.error(`dev-hub: room ${room.id} couldn't get a lead of its own`, error);
      // Not joined: nothing half-made stays, and the next start tries again.
      if (sessionId && !joined) {
        await call(user, "lead.endRoomLead", { sessionId }).catch(() => undefined);
        await call(user, "sessions.remove", { id: sessionId }).catch(() => undefined);
        continue;
      }
    }
    // Joined: the main lead hears once that the room has its own lead now.
    if (joined && sessionId) {
      await call(user, "lead.tookOverRoom", { sessionId }).catch((error: unknown) =>
        console.error(`dev-hub: telling the lead about room ${room.id} failed`, error),
      );
    }
  }
}

// ---- Delivery ---------------------------------------------------------------

/**
 * The text a recipient's session gets: a header, the message, how to answer. The lead
 * answers the person with what it writes (room-one-chat.md 3.5), not with a post.
 */
function deliveredText(room: Room, message: Message, name: string, afterStop = false): string {
  const answer =
    name === LEAD && message.from === USER
      ? "What you write as you end this turn reaches the user as your answer."
      : `Answer with rooms_post with replyTo ${message.seq} if needed.`;
  return (
    `[room "${room.title}" · #${message.seq} · from ${message.from} · to ${message.to}]\n\n` +
    (afterStop ? `${STOP_NOTICE}\n\n` : "") +
    `${message.text}\n\n${answer}`
  );
}

/** What the user's first message after a stop opens with, for each of its recipients. */
export const STOP_NOTICE =
  "[dev-hub] The user stopped the room: every member's turn was interrupted and messages " +
  "still waiting were dropped. This message is their instruction: follow it before " +
  "anything you were doing.";

/** The person's word resets the loop guard and resumes a paused or stopped room (flush it then). */
export function personSpoke(ctx: VerbContext, store: RoomsStore, room: Room): void {
  if (room.sincePerson === 0 && room.status !== "paused") return;
  emit(ctx, {
    type: "rooms.upserted",
    room: store.update(room.id, { sincePerson: 0, status: "open" }),
  });
}

/** Who a message goes to: the named member, or every member but the sender; none for user. */
export function recipientsOf(room: Room, from: string, to: string): string[] {
  if (to === USER) return [];
  if (to === ALL) {
    return room.members.filter((m) => !m.removedAt && m.name !== from).map((m) => m.name);
  }
  return [to];
}

/**
 * When Claude's usage limit holds for any of these sessions' providers
 * (docs/specs/providers.md 6): the latest reset time of a rejected window
 * still ahead (sessions.account), else null. A member not started yet asks
 * about the default provider. With an API key no plan limits are reported,
 * so rooms never waits.
 */
export async function limitResets(
  ctx: VerbContext,
  sessionIds: readonly (string | null | undefined)[],
): Promise<string | null> {
  if (!ctx.verb?.("sessions.account")) return null;
  const resets = await Promise.all(
    [...new Set(sessionIds)].map(async (sessionId) => {
      try {
        const input = sessionId ? { sessionId } : {};
        return resetAhead((await call<{ limits: Windows }>(ctx, "sessions.account", input)).limits);
      } catch {
        return null;
      }
    }),
  );
  return (
    resets
      .filter((r) => r !== null)
      .toSorted()
      .at(-1) ?? null
  );
}

type Windows = Record<string, { status: string; resetsAt: string | null } | null>;

/** The latest reset ahead of a rejected window, or null. */
function resetAhead(limits: Windows): string | null {
  const ahead = Object.values(limits)
    .filter((w) => w?.status === "rejected" && w.resetsAt && Date.parse(w.resetsAt) > Date.now())
    .map((w) => w!.resetsAt!)
    .toSorted();
  return ahead.at(-1) ?? null;
}

/** Per room, the delivery under way: one at a time, so messages go out in order. */
const flushing = new Map<string, Promise<void>>();

/** The one timer to the usage limit's reset (rooms' start hook owns it). */
let timer: NodeJS.Timeout | undefined;
let timerCtx: VerbContext | undefined;

/** Ends the reset timer (rooms' stop hook). */
export function stopTimer(): void {
  clearTimeout(timer);
  timer = undefined;
  timerCtx = undefined;
}

/** Remembers the context the reset timer delivers with (rooms' start hook). */
export function setTimerContext(ctx: VerbContext): void {
  timerCtx = ctx;
}

/** When the reset timer fires (epoch ms), while it is set. */
let timerAt = 0;

/**
 * Sets the one reset timer, keeping the earliest: rooms wait for their own
 * recipients' providers, and the first reset delivers every room again (one
 * still held sets the timer anew).
 */
function wakeAt(ctx: VerbContext, iso: string) {
  // A second past the reset, so the window has turned over. setTimeout holds ~24 days.
  const at = Date.parse(iso) + 1000;
  if (timer && timerAt <= at) return;
  clearTimeout(timer);
  const run = timerCtx ?? ctx;
  timerAt = at;
  timer = setTimeout(
    () => {
      timer = undefined;
      void deliverOverdue(run);
    },
    Math.min(Math.max(at - Date.now(), 0), 2 ** 31 - 1),
  );
  timer.unref?.();
}

/**
 * A provider's usage moved, or a session moved to another provider
 * (`sessions.account`): while messages wait for a limit's reset, the rooms
 * look again now, each asking about its recipients' providers; one still
 * held waits for its reset again. Nothing while none waits.
 */
export async function accountChanged(_event: HubEvent, ctx: VerbContext): Promise<void> {
  if (!timer) return;
  clearTimeout(timer);
  timer = undefined;
  await deliverOverdue(timerCtx ?? ctx);
}

/** Delivers whatever waits in every open room (at start-up and at the reset time). */
export async function deliverOverdue(ctx: VerbContext): Promise<void> {
  const store = createRoomsStore(ctx.db);
  for (const roomId of store.roomsWaiting()) await flush(ctx, roomId);
}

/**
 * Delivers a room's waiting messages in order, while the room is open and the
 * usage limit doesn't hold. Each message that reached someone counts once
 * toward the loop guard, unless the user sent it; the room pauses when the
 * count reaches pauseAfter.
 */
export function flush(ctx: VerbContext, roomId: string): Promise<void> {
  const before = flushing.get(roomId) ?? Promise.resolve();
  const next = before.then(() => flushNow(ctx, roomId));
  const settled = next.catch((error: unknown) =>
    console.error(`dev-hub: delivering in room ${roomId} failed`, error),
  );
  flushing.set(roomId, settled);
  void settled.finally(() => {
    if (flushing.get(roomId) === settled) flushing.delete(roomId);
  });
  return settled;
}

async function flushNow(ctx: VerbContext, roomId: string): Promise<void> {
  const store = createRoomsStore(ctx.db);
  while (true) {
    const room = store.get(roomId);
    if (!room || room.status !== "open") return;
    // The user's first message after a stop goes out ahead of older waiting ones, with
    // STOP_NOTICE (docs/specs/room-one-chat.md 3.6); kept until nothing of it waits.
    const firstId = store.firstOut(roomId);
    const head = firstId === null ? undefined : store.message(firstId);
    const afterStop = head !== undefined && Object.values(head.recipients).includes("waiting");
    if (firstId !== null && !afterStop) store.setFirstOut(roomId, null);
    const message = afterStop ? head : store.nextWaiting(roomId);
    if (!message) return;
    const waiting = Object.entries(message.recipients).filter(([, s]) => s === "waiting");
    const sessions = waiting.map(([name]) => room.members.find((m) => m.name === name)?.sessionId);
    const resets = await limitResets(ctx, sessions);
    if (resets) {
      wakeAt(ctx, resets);
      return;
    }
    const recipients = { ...message.recipients };
    // The person's images and files, read once for every recipient; gone, nobody gets it.
    const extra = await outgoing(ctx, message).catch((error: unknown) => {
      console.error(`dev-hub: room ${roomId}'s #${message.seq} lost its files`, error);
      return null;
    });
    for (const [name, state] of Object.entries(recipients)) {
      if (state !== "waiting") continue;
      // Closed (or paused by the user's settings) meanwhile: the rest waits; a closed room's
      // members stay stopped (sessions.send would resume them).
      if (store.get(roomId)?.status !== "open") break;
      recipients[name] = extra
        ? await deliverTo(ctx, room, message, name, afterStop, extra)
        : "not delivered";
      if (recipients[name] === "not delivered")
        tellLeadUndelivered(ctx, store, room, message, name);
    }
    emit(ctx, {
      type: "rooms.message",
      roomId,
      projectId: room.projectId,
      message: store.setDelivery(message.id, recipients),
    });
    if (message.from === USER || !Object.values(recipients).includes("delivered")) continue;
    const now = store.get(roomId)!;
    const count = now.sincePerson + 1;
    const pauseAfter = store.pauseAfter();
    // Only an open room pauses: a close during the delivery stays a close.
    const status =
      now.status === "open" && pauseAfter > 0 && count >= pauseAfter ? "paused" : now.status;
    emit(ctx, {
      type: "rooms.upserted",
      room: store.update(roomId, { sincePerson: count, status }),
    });
  }
}

/**
 * dev-hub's own message to the room's lead (room-one-chat.md 3.4), queued as
 * any message is: it waits while the room is paused or the usage limit holds,
 * and counts toward the loop guard. Nothing when the room has no lead of its
 * own, or when one about the same thing (`about`) still waits.
 */
export function tellLead(
  ctx: VerbContext,
  store: RoomsStore,
  room: Room,
  text: string,
  about: string,
): Message | null {
  if (!store.hasKey(room.id, LEAD)) return null;
  const waits = store
    .waitingFor(room.id, LEAD)
    .some((m) => m.from === DEV_HUB && m.text.startsWith(about));
  if (waits) return null;
  const message = store.addMessage(room.id, DEV_HUB, LEAD, text, [LEAD]);
  emit(ctx, { type: "rooms.message", roomId: room.id, projectId: room.projectId, message });
  return message;
}

/**
 * A message between agents that didn't reach a member: the lead hears of it
 * (the person sees only the lead's words). Not one from the person, one to
 * the lead (the person sees those), nor dev-hub's own.
 */
function tellLeadUndelivered(
  ctx: VerbContext,
  store: RoomsStore,
  room: Room,
  message: Message,
  name: string,
): void {
  if ([USER, DEV_HUB].includes(message.from) || name === LEAD) return;
  const about = `#${message.seq} from ${message.from} to ${name} wasn't delivered`;
  tellLead(
    ctx,
    store,
    room,
    `${about}: its session refused it or is gone. Only the user's messages reach a member ` +
      "the user put in a looser permission mode than auto. Pass it on another way, or tell " +
      "the user.",
    about,
  );
}

/** The room's steer key for a delivery to a member. */
function steerKeyOf(ctx: VerbContext, room: Room): { steerKey?: string } {
  const key = createRoomsStore(ctx.db).steerKeyIfAny(room.id);
  return key ? { steerKey: key } : {};
}

/**
 * Sends one message to one member as a turn, as its poster (D17: an agent's is refused by
 * a session loosened past auto). The room's steer key lets it reach a member in auto. A
 * `lead` without a key of its own is the main lead joined before room leads, whose room
 * couldn't get a lead of its own: never delivered, so room traffic stays out of its chat.
 */
async function deliverTo(
  ctx: VerbContext,
  room: Room,
  message: Message,
  name: string,
  afterStop = false,
  extra: { attachments?: NewImage[]; files?: NewFile[] } = {},
): Promise<Delivery> {
  const poster = ctx.as?.(message.from === USER ? "user" : "agent") ?? ctx;
  try {
    const store = createRoomsStore(ctx.db);
    if (name === LEAD && !store.hasKey(room.id, LEAD)) return "not delivered";
    // Read now: a member removed while this message went out to others gets nothing.
    const member = store.get(room.id)?.members.find((m) => m.name === name);
    // A removed member gets nothing more: what waited for it stays undelivered.
    if (!member?.sessionId || member.removedAt) return "not delivered";
    const sessionId = member.sessionId;
    await call(poster, "sessions.send", {
      id: sessionId,
      text: deliveredText(room, message, name, afterStop),
      ...extra,
      ...steerKeyOf(ctx, room),
    });
    return "delivered";
  } catch {
    return "not delivered";
  }
}
