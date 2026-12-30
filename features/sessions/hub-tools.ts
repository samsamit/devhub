// dev-hub's own tools inside every dev-hub session (D17): an in-process MCP
// server named `devhub`. Two sets:
// - a normal session gets the read verbs kept to a project (their scope names
//   a project or session, or lists projects) plus opening a view, kept to the
//   session's own project;
// - a session with a profile (sessions.startWithProfile) gets every verb an
//   agent may call as a tool, kept to the projects its scope verb names (read
//   again on every call).
// A dev-hub agent's session (its profile or role names the `agent`: the
// lead, a room member) gets what its tool switches leave on (core's
// `agent-tools.ts`): the lead out of the profile set, a role out of the normal
// set plus the write verbs kept to a project that the user switched on. A
// project session (no profile, no role) runs as the "Project sessions" agent
// (`docs/specs/session-tools.md`): the normal set and pages write by default,
// what else the user switches on, kept to its own project. Bound verbs and the
// profile's scope verb stay outside the switches.
// Each verb's declared scope (VerbScope) says how to keep a call in; a verb
// without one refuses. Never approve or `agents: false` verbs. The tools are
// pre-allowed, so they never prompt: they run as an agent caller and touch
// only the projects in scope.

import {
  agentAnswer,
  agentRefusal,
  agentTools,
  agentToolVerbs,
  keptToProjects,
  offeredVerbs,
  VerbFailure,
  type AgentEntry,
  type AgentRef,
  type AgentTool,
  type Verb,
  type VerbContext,
  MENTION_GUIDE,
} from "@dev-hub/core";
import { createSdkMcpServer, tool, type McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { BoundVerb, Contact, SessionProfile, SessionRole } from "./chat.ts";
import { QUESTION_GUIDE } from "./question.ts";

export const HUB_SERVER = "devhub";

/** The one non-read verb (core's) a normal session may call: it only changes what the window shows. */
const SHOWS_ONLY = "hub.openView";

/** Longest tool answer, in characters; a long transcript is cut from the start. */
const MAX_TEXT = 60_000;

export const toolName = (verb: string) => verb.replace(/\./g, "_");

/** Claude Code's name for a tool of this server, as allowedTools spells it. */
export const allowedName = (verb: string) => `mcp__${HUB_SERVER}__${toolName(verb)}`;

const hasObjectInput = (verb: Verb) => verb.input instanceof z.ZodObject;

/** A profile session's verbs: every verb an agent may call, never approve or `agents: false` ones. */
export const profileToolVerbs = (verbs: readonly Verb[]) => offeredVerbs(verbs, "all");

/** A normal session's verbs: reads kept to a project, and opening a view (a role's defaults). */
export const sessionToolVerbs = (verbs: readonly Verb[]) =>
  offeredVerbs(verbs, "read").filter((verb) => verb.risk === "read" || verb.name === SHOWS_ONLY);

/** Where the user switches project sessions' tools, as a session is told it. */
export const PROJECT_SESSIONS_PLACE = "Settings → Agents → Project sessions";

/**
 * Every project session (no profile, no role): the person's, the lead's, a
 * ticket's. Read on, write off but for pages (it may write the plan it shows)
 * and settings (it may propose a change for the person to approve, T-58).
 * The key has no colon: a role's key always has one (`<plugin>:<agent>`, or
 * `<plugin>:<agent>@<projectId>` for a personal library's role), so no
 * library agent file takes it (and `agentOf` refuses one that would).
 */
export const PROJECT_SESSIONS = {
  key: "project-sessions",
  defaults: "read",
  writes: ["pages", "settings"],
} as const satisfies AgentRef;

/** Project sessions as Settings → Agents lists them. */
export const PROJECT_SESSIONS_ENTRY: AgentEntry = {
  ...PROJECT_SESSIONS,
  writes: [...PROJECT_SESSIONS.writes],
  title: "Project sessions",
  description:
    "Every session dev-hub starts in a project, ticket sessions too; each is kept to its own " +
    "project. A ticket session's tools for its own ticket stay on.",
};

/**
 * The dev-hub agent a session runs as: the lead's profile or a room member's
 * role, or Project sessions for a session with neither; null for a profile or
 * role that names no agent.
 */
export function agentOf(profile: SessionProfile | null, role: SessionRole | null): AgentRef | null {
  if (profile?.agent) {
    return {
      key: profile.agent,
      defaults: "all",
      ...(profile.tools ? { only: profile.tools } : {}),
    };
  }
  // A role never shares Project sessions' switches, whatever its name.
  if (role?.agent === PROJECT_SESSIONS.key) return null;
  if (role?.agent) return { key: role.agent, defaults: "read" };
  if (!profile && !role) return PROJECT_SESSIONS;
  return null;
}

/**
 * What a project session is told of its switches: the groups switched off and
 * where the user turns them on, so it asks rather than works around them.
 */
export function switchedOffNote(db: VerbContext["db"], all: readonly Verb[]): string {
  const off = agentTools(db, PROJECT_SESSIONS, all).features.flatMap((f) =>
    (["read", "write"] as const)
      .filter((risk) => f[risk] === false)
      .map((r) => `${f.feature} ${r}`),
  );
  const where =
    `The user turns dev-hub tools on or off for every project session in ${PROJECT_SESSIONS_PLACE}; ` +
    "when you need one that is off, tell the user so rather than working around it.";
  return off.length === 0 ? where : `Switched off for this session: ${off.join(", ")}. ${where}`;
}

/** Where a session's tools may reach. */
export type ToolScope = {
  /** The projects in scope now; read on every call, so a change applies to the next one. */
  projects: () => Promise<ReadonlySet<string>>;
  /** A dev-hub session's project, for verbs that take a session id. */
  projectOfSession: (id: string) => string | undefined;
  /** Why a call outside the scope is refused, for the agent to read. */
  outside: (projectId: string) => string;
  /** The profile's scope verb: the session may always ask it what it may reach. */
  scopeVerb?: string;
};

/**
 * Runs a tool's verb kept to the scope, as the verb's own scope declares: a
 * project must be in it (a verb that takes one defaults to the only project in
 * scope, or asks for one), a session must belong to a project in it, listed
 * projects are cut to it, and a call reaching beyond its project, or by a verb
 * that declares no scope or leaves out a session it names, is refused. Pre-allowed tools
 * must not reach other projects.
 */
function scopedCall(ctx: VerbContext, scope: ToolScope) {
  const call = ctx.call!;
  return async (verb: Verb, args: Record<string, unknown>): Promise<unknown> => {
    const declared = verb.scope;
    if (declared === "free" || verb.name === scope.scopeVerb) return call(verb.name, args);
    if (typeof declared !== "object" || !keptToProjects(verb)) {
      throw new VerbFailure(
        `${verb.name} isn't about one project, so it can't be kept to the projects this ` +
          "session may reach; the user can call it in dev-hub",
      );
    }
    const visible = await scope.projects();
    const check = (projectId: string | undefined) => {
      if (projectId !== undefined && !visible.has(projectId))
        throw new VerbFailure(scope.outside(projectId));
    };
    const input = { ...args };
    if (declared.project) {
      if (input[declared.project] === undefined) {
        if (visible.size !== 1) {
          throw new VerbFailure(
            `name the project: ${declared.project} is one of ` +
              `${[...visible].join(", ") || "(none in scope)"}`,
          );
        }
        input[declared.project] = [...visible][0];
      }
      check(String(input[declared.project]));
    }
    if (declared.session) {
      // Left out, the verb might reach every session: a scoped caller must name one.
      const session = input[declared.session];
      if (typeof session !== "string") {
        throw new VerbFailure(`name the session: ${verb.name} needs ${declared.session}`);
      }
      // An unknown session id passes on, so the verb answers that it doesn't exist.
      check(scope.projectOfSession(session));
    }
    if (declared.beyond && (await declared.beyond(verb.input.parse(input), ctx))) {
      throw new VerbFailure(
        `${verb.name} may change only files inside the project here, not the user's own ` +
          "~/.claude or dev-hub's library (every project loads those); the user can do that " +
          "in dev-hub",
      );
    }
    const out = await call(verb.name, input);
    if (!declared.lists) return out;
    const listed = (out as Record<string, { id: string }[]>)[declared.lists] ?? [];
    return { ...(out as object), [declared.lists]: listed.filter((p) => visible.has(p.id)) };
  };
}

function answer(value: unknown) {
  let text = JSON.stringify(value);
  if (text.length > MAX_TEXT)
    text = `…(cut to the last ${MAX_TEXT} characters)${text.slice(-MAX_TEXT)}`;
  return { content: [{ type: "text" as const, text }] };
}

const EXTRA: Partial<Record<string, string>> = {
  "hub.openView":
    ' You can show the user a session or subsession this way: kind "session", params ' +
    '{ "id": "<dev-hub session id>" }, pane "right" (beside the chat they are in).',
};

/** A session's `devhub` server and the tool names to pre-allow. */
export type HubTools = {
  /** The in-process server, added with `setMcpServers` under HUB_SERVER; absent: no tools. */
  server?: McpServerConfig;
  /** Every tool's allowedTools name: they never prompt. */
  allowedTools: string[];
};

/**
 * Whether a verb may be bound into a session: an agent may call it and its
 * input is an object holding every bound field. Approve and `agents: false`
 * verbs never qualify.
 */
export function bindRefusal(verb: Verb | undefined, bound: BoundVerb): string | undefined {
  if (!verb) return `there is no verb "${bound.verb}"`;
  const refused = agentRefusal(verb);
  if (refused) return `${verb.name} can't be bound into a session: ${refused}`;
  if (!hasObjectInput(verb)) return `${verb.name} takes no fields to bind`;
  const shape = (verb.input as z.ZodObject).shape;
  const unknown = Object.keys(bound.bind).filter((key) => !(key in shape));
  if (unknown.length > 0) return `${verb.name} has no field ${unknown.join(", ")}`;
  return undefined;
}

/** One tool of a session's `devhub` server, before it is served: what the model is shown. */
export type HubToolSpec = {
  verb: Verb;
  /** The description the model reads: the verb's, plus what holds inside a session. */
  description: string;
  /** The verb's input fields the model fills in; its bound fields are left out. */
  shape: Record<string, z.ZodType>;
  /** The fields dev-hub fills in on every call; empty for a general tool. */
  bind: Record<string, unknown>;
  /** Outside the tool switches: a bound verb, or the profile's scope verb. */
  exempt: boolean;
};

/**
 * The tools a session gets, in order, as its profile, bound verbs and (for a
 * dev-hub agent) tool switches make them: the one list that both the
 * session's server (`hubTools`) and an agent's make-up (`toolsMakeup`) are
 * built from. A bound verb replaces that verb's general tool.
 */
export function hubToolSpecs(
  db: VerbContext["db"],
  all: readonly Verb[],
  profile: SessionProfile | null = null,
  boundVerbs: readonly BoundVerb[] = [],
  agentRef: AgentRef | null = null,
): HubToolSpec[] {
  // A ceiling holds for bound verbs too: nothing past it is ever a tool.
  const ceiling = agentRef?.only ?? profile?.tools;
  const bound = new Map(
    boundVerbs.flatMap((b) => {
      const verb = all.find((v) => v.name === b.verb);
      return verb && bindRefusal(verb, b) === undefined && (!ceiling || ceiling.includes(verb.name))
        ? [[verb.name, { verb, bind: b.bind }]]
        : [];
    }),
  );
  // The scope verb stays a tool whatever the switches say: the session may always ask what it reaches.
  const exempt = (verb: Verb) => bound.has(verb.name) || verb.name === profile?.scopeVerb;
  const offered = agentRef
    ? offeredVerbs(all, agentRef.defaults, agentRef.only)
    : profile
      ? offeredVerbs(all, "all", profile.tools)
      : sessionToolVerbs(all);
  // A ceiling never takes the scope verb away: it is how the session's tools are kept in.
  const scopeVerb = profile && all.find((v) => v.name === profile.scopeVerb);
  if (
    scopeVerb &&
    !offered.includes(scopeVerb) &&
    agentRefusal(scopeVerb) === undefined &&
    hasObjectInput(scopeVerb)
  ) {
    offered.push(scopeVerb);
  }
  const on = agentRef ? new Set(agentToolVerbs(db, agentRef, all)) : null;
  const general = offered.filter(
    (verb) => !bound.has(verb.name) && (!on || on.has(verb) || exempt(verb)),
  );
  const verbs = [...general, ...[...bound.values()].map((b) => b.verb)];
  const note = profile
    ? " Kept to the projects you may reach."
    : " From inside a session: only that session's own project.";
  return verbs.map((verb) => {
    const bind = bound.get(verb.name)?.bind ?? {};
    const shape = Object.fromEntries(
      Object.entries((verb.input as z.ZodObject).shape).filter(
        // A field marked `internal` in its meta is dev-hub's own to fill in, never the model's.
        ([key, field]) => !(key in bind) && !(field as z.ZodType).meta()?.internal,
      ),
    );
    // A field dev-hub fills in is set for this session: the project note applies only to the rest.
    const kept = keptToProjects(verb) && !Object.keys(bind).some((k) => k === projectField(verb));
    return {
      verb,
      description: verb.description + (EXTRA[verb.name] ?? "") + (kept ? note : ""),
      shape,
      bind,
      exempt: exempt(verb),
    };
  });
}

/** The tools as an agent's make-up lists them (core's AgentTool): what `hubTools` serves, described. */
export const toolsMakeup = (specs: readonly HubToolSpec[]): AgentTool[] =>
  specs.map(({ verb, description, shape, bind }) => ({
    name: allowedName(verb.name),
    verb: verb.name,
    description,
    // As the server lists it: what the model may pass in (a field with a default is optional).
    parameters: z.toJSONSchema(z.object(shape), { io: "input" }) as Record<string, unknown>,
    risk: verb.risk === "read" ? "read" : "write",
    bound: Object.keys(bind),
  }));

/**
 * One session's dev-hub tools: its `devhub` server and the names to pre-allow,
 * or no server when this context can't look verbs up (a bare test context).
 * `projectOfSession` places a session id; a profile widens the tools.
 * `upFront` (a profile's or role's) names the verbs whose tools load in full
 * at the start, the rest waiting behind tool search; a profile without it
 * loads every tool. A bound
 * verb replaces that verb's general tool: dev-hub fills in its bound fields,
 * which the tool's schema leaves out.
 */
export function hubTools(
  ctx: VerbContext,
  session: { id: string; projectId: string; contact?: Contact },
  projectOfSession: (id: string) => string | undefined,
  profile: SessionProfile | null = null,
  boundVerbs: readonly BoundVerb[] = [],
  agentRef: AgentRef | null = null,
  upFront?: readonly string[],
): HubTools {
  // Claude calls these, so they run as an agent (e.g. a view opens on the right), and
  // as this session: verbs read `ctx.session` to know which session called (startedBy).
  const agent = ctx.as?.("agent", { session: session.id }) ?? {
    ...ctx,
    caller: "agent" as const,
    session: session.id,
  };
  const { call } = agent;
  if (!agent.verbs || !call) return { allowedTools: [] };
  // A dev-hub agent's general tools also run switched, so ctx.call refuses one switched off.
  const switched =
    (agentRef && ctx.as?.("agent", { session: session.id, agent: agentRef })) || agent;
  // Read when the query starts: a feature switched while it runs shows in the session's
  // tools from its next start; a switched-off verb's tool answers "no verb" meanwhile.
  const specs = hubToolSpecs(ctx.db, agent.verbs(), profile, boundVerbs, agentRef);
  // Only what this server serves: the host lets a tool added by a later rebuild through
  // `canUseTool` while the rebuilt server serves it (never a wider static list).
  const allowedTools = specs.map((spec) => allowedName(spec.verb.name));
  if (specs.length === 0) return { allowedTools: [] };

  const scope: ToolScope = profile
    ? {
        projects: async () => {
          try {
            const out = (await call(profile.scopeVerb, {})) as { projectIds?: unknown };
            return new Set(z.array(z.string()).parse(out.projectIds));
          } catch {
            return new Set();
          }
        },
        projectOfSession,
        outside: (projectId) =>
          `project ${projectId} isn't one this session may reach; the user chooses those in dev-hub`,
        scopeVerb: profile.scopeVerb,
      }
    : {
        projects: async () => new Set([session.projectId]),
        projectOfSession,
        outside: () =>
          `this session reads only its own project (${session.projectId}); the user can open others in dev-hub`,
      };
  const scoped = scopedCall(agent, scope);
  const scopedSwitched = switched === agent ? scoped : scopedCall(switched, scope);

  const tools = specs.map(({ verb, description, shape, bind, exempt }) =>
    tool(
      toolName(verb.name),
      description,
      shape,
      async (args) => {
        try {
          const via = exempt ? scoped : scopedSwitched;
          const input = { ...args, ...bind };
          // The agent reads the verb's short reply (agentReply), not always the whole output.
          const output = await via(verb, input);
          return answer(agentAnswer(verb, output, verb.input.safeParse(input).data));
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          return { content: [{ type: "text" as const, text }], isError: true };
        }
      },
      {
        annotations: { readOnlyHint: verb.risk === "read" },
        ...(upFront?.includes(verb.name) ? { alwaysLoad: true } : {}),
      },
    ),
  );
  // A session that may ask the user learns how a question reads on dev-hub's card (T-114).
  // A session that may only ask for permissions has no AskUserQuestion, profile or not.
  const asks = (profile ? profile.askUser : true) && session.contact !== "permissions";
  const asking = asks ? ` ${QUESTION_GUIDE}` : "";
  const server = createSdkMcpServer({
    name: HUB_SERVER,
    version: "0.1.0",
    // A profile session without up-front verbs has no tool search: load them all.
    ...(profile && !upFront ? { alwaysLoad: true } : {}),
    instructions: profile
      ? `This conversation is dev-hub session ${session.id}. These tools are dev-hub's verbs, ` +
        "kept to the projects the user lets this session reach. " +
        MENTION_GUIDE +
        asking
      : `This conversation is dev-hub session ${session.id} in project ${session.projectId}; ` +
        "the user is watching it in dev-hub's center pane. Subagents you start become its " +
        `subsessions (sessions_list: parentId ${session.id}). To show the user a session, ` +
        'subsession or other view, call hub_openView (kind "session", params { id }) and it ' +
        `opens in the right pane. ${MENTION_GUIDE}${asking}` +
        (agentRef?.key === PROJECT_SESSIONS.key
          ? ` ${switchedOffNote(ctx.db, agent.verbs())}`
          : ""),
    tools,
  });
  return { server, allowedTools };
}

/** The input field a verb's scope names its project by, if any. */
const projectField = ({ scope }: Verb) => (typeof scope === "object" ? scope.project : undefined);
