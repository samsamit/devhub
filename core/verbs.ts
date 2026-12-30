// A verb is the one way to do something in dev-hub (P4). The UI, the CLI and
// the lead's MCP tools all call verbs, so the lead can do what the user can.

import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { HubEvent } from "./events.ts";
import type { Files } from "./files.ts";
import type { Secrets } from "./secrets.ts";

/**
 * Who made the call: "user" (the UI, the user's own `devhub` in a terminal) or
 * "agent" (dev-hub's in-session tools, `devhub mcp`, or `devhub` run inside a
 * dev-hub session). Agents never approve (D17), and a verb may refuse them more.
 */
export type Caller = "user" | "agent";

export type VerbContext = {
  /** Who made the call; unset counts as "user" (a bare test context). */
  caller?: Caller;
  /**
   * The dev-hub session whose in-session `devhub` tools made the call, set
   * by those tools, and carried on by a feature that calls another verb as
   * the user on that session's behalf. The CLI and `devhub mcp` leave it unset: their
   * DEV_HUB_SESSION_ID is an environment variable any process can fake.
   */
  session?: string;
  /**
   * The dev-hub agent (the lead, a role) whose in-session tools made the
   * call, set only through `as`, never carried over to another context.
   * `call` checks the agent's tool switches (`agent-tools.ts`) after the
   * floor, then runs the verb without it: the verbs a verb calls itself are
   * not switched (the floor still holds for them).
   */
  agent?: AgentRef;
  /**
   * The feature whose own context (the one its `start` hook and `on`
   * handlers get) made this call through `ctx.call` (ADR 0004). Set by core
   * only, for that call only: no transport (HTTP, the event socket, the CLI,
   * MCP, in-session tools) sets it, and a verb's own further calls don't
   * carry it. A verb that requires it is a feature's alone.
   */
  from?: string;
  /**
   * Whether the agent whose switched call this verb runs for has the verb `name`
   * switched off (`agent-tools.ts`). For a verb that combines other features' data
   * (the dashboard): the verbs it calls itself aren't switched, so it asks, and leaves
   * out what that agent may not read. Set only in the context of a call an agent's
   * switches let through, for that verb alone (its own calls don't carry it); unset
   * means no switches apply.
   */
  switchedOff?: (name: string) => boolean;
  /** dev-hub's database. A feature touches only its own `<feature>_` tables. */
  db: DatabaseSync;
  /** Publishes an event carrying the changed item: `{ type: "projects.added", project }`. */
  emit: (event: HubEvent) => void;
  /** The project the call is about, when it is about one. */
  projectId?: string;
  /**
   * The secrets of the feature this context was handed to (ADR 0001): a
   * verb's own feature in its `run`, the manifest's in `start` and `on`
   * (keep that one for timers). Core scopes it, so a name is the feature's
   * own (`account.<id>`). Server code only: a value read here goes in no
   * output, event, log line or error. Unset in core's own verbs, in a context
   * from `as` (it is for calling verbs) and in one made by hand without it.
   */
  secrets?: Secrets;
  /**
   * The files of the feature this context was handed to (`files.ts`), kept to
   * it like `secrets`. Unset where `secrets` is, and when the hub has no store.
   */
  files?: Files;
  /**
   * Calls another verb by name with the same context, parsing its input and
   * output like a transport does. This is how one feature uses another (D8):
   * `await ctx.call("projects.list", {})`. Throws `VerbFailure` when no verb
   * has that name. Set by `createVerbContext`; a test context may leave it out.
   */
  call?: (name: string, input: unknown) => Promise<unknown>;
  /**
   * Looks a verb up by name (undefined when none has it), for code that
   * offers verbs onward, e.g. as an agent's tools. Set by `createVerbContext`.
   */
  verb?: (name: string) => Verb | undefined;
  /** Every verb this hub has, enabled features' and core's. Set by `createVerbContext`. */
  verbs?: () => Verb[];
  /**
   * The same context for another caller, and the calling session and agent
   * when given (never carried over); dev-hub's in-session tools run verbs as
   * `as("agent", { session, agent })`. Set by `createVerbContext`.
   */
  as?: (caller: Caller, options?: { session?: string; agent?: AgentRef }) => VerbContext;
  /**
   * The names this feature's customisation `name` offers (its `offers`)
   * changed in `project`: core emits `hub.customised` for it there, so an
   * open form shows them. Set in the context a feature's `start` and `on`
   * get.
   */
  reoffer?: (customisation: string, project: string) => void;
};

/**
 * A dev-hub agent as its tool switches know it: its key (`lead`, or a role's
 * `<plugin>:<agent>`) and its defaults: "all" (the lead: every switch on) or
 * "read" (a role: read on, write off).
 */
export type AgentRef = {
  key: string;
  defaults: "all" | "read";
  /**
   * For "read" defaults: the features whose write switch is on by default too
   * (project sessions get pages'). Never past the floor (`agentRefusal`).
   */
  writes?: readonly string[];
  /**
   * A ceiling: the only verbs this agent may ever be offered or call
   * (`hub.openView` always stays). Its switches narrow within it, never past
   * it; left out, no ceiling. A built-in agent kept narrow in code (the
   * recruiter, ADR 0011) names one.
   */
  only?: readonly string[];
};

export type VerbRisk = "read" | "write" | "approve";

/**
 * How a call relates to projects, so a caller kept to some projects (a
 * dev-hub session's tools) can be kept to them. A verb without one is refused
 * to such callers: it can't be kept in scope.
 * - "free": it touches no project (dev-hub itself, the user's account).
 * - "beyond": it reaches past any one project (e.g. adds one): always refused to them.
 * - an object naming input fields: `project` names a project (a scoped caller
 *   fills it in when it may reach only one), `session` a dev-hub session (the
 *   call is about that session's project); `lists` an output field listing
 *   projects (each with an `id`), cut to those the caller may reach; `beyond`
 *   says when a call reaches past the project it names (into the user's own
 *   ~/.claude, which every project loads).
 */
export type VerbScope<I = unknown> =
  | "free"
  | "beyond"
  | {
      project?: string;
      session?: string;
      lists?: string;
      beyond?: (input: I, ctx: VerbContext) => boolean | Promise<boolean>;
    };

export type Verb<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> = {
  /** `<feature>.<action>`, e.g. `sessions.start`. Becomes the CLI command and MCP tool name. */
  name: string;
  /** What it does and when to use it, written for the lead agent to read. */
  description: string;
  input: I;
  output: O;
  /**
   * What calling it can do, for deciding who may call it (default "write"):
   * read — only looks; write — changes things or starts work; approve —
   * grants what a person must grant (e.g. answering a permission prompt).
   * Agents never get "approve" verbs as tools and the server refuses them from
   * agent callers; approving stays with the user (a paired browser, ADR 0006).
   */
  risk?: VerbRisk;
  /**
   * Still runs once shutdown has begun (default: only "read" verbs do), for
   * verbs that end or settle work rather than start it, e.g. stopping a session.
   */
  whileClosing?: boolean;
  /** How a call relates to projects (see VerbScope); unset refuses agents kept to projects. */
  scope?: VerbScope<z.infer<I>>;
  /**
   * false: the user's alone, like approve verbs: never an agent's tool, and
   * refused to agent callers (e.g. starting the lead, setting what a session may reach).
   */
  agents?: false;
  /**
   * The input fields that carry a secret the person gives (a token, an API
   * key), each a string of the input object, stored with `ctx.secrets.set`.
   * Such a verb is the user's alone, as with `agents: false`, and no verb can
   * say otherwise: an agent's call would leave the value in its transcript.
   * Core replaces the value by `[secret]` wherever the call would give it
   * back (output, events it emits, error text, the server's log), and the CLI
   * takes the input on stdin only.
   */
  secret?: readonly string[];
  /**
   * Agents may propose a call of this verb for the person to approve
   * (docs/specs/setting-proposals.md, ADR 0016): the settings feature shows
   * what `describe` gives and, on the person's click, makes the call as the
   * person. For settings only; never deleting, hiring, pushes or anything
   * outward-facing. Refused on a verb that takes a secret, has no object input
   * or is scoped by a session; `tests/architecture.test.ts` pins the list.
   */
  proposable?: Proposable<z.infer<I>>;
  /**
   * What an agent's tool call gets back, when it needs less than the output
   * (an id and revision, not the whole page it just sent), or when a read's
   * output is more than an agent's tool output holds (a long page's outline,
   * not its HTML; pages.get): dev-hub's
   * in-session tools and `devhub mcp` answer with it. The UI, the CLI,
   * `ctx.call` and events keep the whole output. Its description says what
   * agents get back ("Agents get back …"), which `tests/architecture.test.ts` holds.
   */
  agentReply?: (output: z.infer<O>, input: z.infer<I>) => unknown;
  run: (input: z.infer<I>, ctx: VerbContext) => Promise<z.infer<O>>;
};

/** One field a proposed call would change, as the person reads it. */
export type ProposalField = {
  /** What it is, for people: "Custom command". */
  label: string;
  /** The value now, as text; null when unset. */
  current: string | null;
  /** The value the call would set, as text; null to clear it. */
  proposed: string | null;
  /**
   * text (default); command: a command line dev-hub would run on the
   * person's machine, shown verbatim; path: a file or folder, verbatim.
   */
  kind?: "text" | "command" | "path";
  /** The proposed value widens what agents may do (a looser mode, a tool switched on). */
  widens?: boolean;
  /**
   * For a command: its file's fingerprint now (`fingerprintCommand`), so a
   * file changed after the proposal refuses the approval.
   */
  pin?: string;
  /** A line under the value for the person: what the approval doesn't cover, say. */
  note?: string;
  /**
   * The current value is the person's to see, not the proposing agent's (the
   * projects the lead sees, another agent's switches): agents get it hidden.
   */
  private?: boolean;
};

/** A proposed call as the person reads it: what it is about, and each field it sets. */
export type ProposalDescription = { title: string; fields: ProposalField[] };

export type Proposable<I = unknown> = {
  /**
   * The one setting the call changes, as a key unique across dev-hub
   * (`workspaces:<projectId>`): a newer proposal touching it supersedes a
   * waiting one.
   */
  setting: (input: I) => string;
  /**
   * The current and proposed values, read without changing anything; throws
   * `VerbFailure` for a call that can't be made (an unknown item). Runs at
   * propose, revise and approve, where any difference refuses the approval.
   * It runs in the proposing agent's context and the agent reads what it
   * gives: show only what that caller may read, and read the feature's own
   * store rather than verbs agents are refused.
   */
  describe: (input: I, ctx: VerbContext) => Promise<ProposalDescription>;
  /**
   * The input an approval calls with, given the fields the person approved:
   * a verb that pins a command adds the pins shown, so it refuses a file that
   * changed in between rather than pinning it. Left out, the stored input.
   */
  withPins?: (input: I, fields: readonly ProposalField[]) => I;
};

/**
 * An expected failure the caller can act on ("that folder is already a
 * project"). The server answers it with 422 and doesn't log it as a crash;
 * any other error is a bug and answers 500.
 */
export class VerbFailure extends Error {}

/** Why an agent's call to an "approve" verb is refused. */
export const APPROVE_REFUSED =
  "approving is the user's call (D17): agents can't call approve verbs; use the dev-hub UI";

/** Why an agent may not call this verb, or undefined when it may. */
export function agentRefusal(verb: Verb): string | undefined {
  if ((verb.risk ?? "write") === "approve") return APPROVE_REFUSED;
  if (verb.agents === false) {
    return `${verb.name} is the user's to call, in the dev-hub UI; agents can't`;
  }
  if (verb.secret?.length) {
    return `${verb.name} takes a secret (${verb.secret.join(", ")}), which only the user gives, in the dev-hub UI; agents can't call it`;
  }
  return undefined;
}

/**
 * What an agent's tool call gets back: the verb's `agentReply`, else the whole
 * output. The verb has run by now, so a reply that throws gives the whole
 * output rather than telling the agent a done write failed.
 */
export function agentAnswer(verb: Verb, output: unknown, input: unknown): unknown {
  if (!verb.agentReply) return output;
  try {
    return verb.agentReply(output, input);
  } catch (error) {
    console.error(`${verb.name}: its agentReply failed; answering with the whole output`, error);
    return output;
  }
}

export function defineVerb<I extends z.ZodType, O extends z.ZodType>(
  // `secret` names fields of this verb's own input; the registry checks it again when it joins.
  verb: Verb<I, O> & {
    secret?: readonly (unknown extends z.infer<I> ? string : keyof z.infer<I> & string)[];
  },
): Verb<I, O> {
  return verb;
}
