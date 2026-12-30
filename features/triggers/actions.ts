// What each action does (spec 6), through the owning feature's verbs. An action
// reads its item again first (the engine has just done that: `ticket`), records
// its own outcome and never throws: a failure is its result.

import { mkdir } from "node:fs/promises";
import {
  projectOf,
  COMMAND_MAX_BYTES,
  CommandError,
  firstLine,
  runPersonCommand,
  type VerbContext,
} from "@dev-hub/core";
import { isLoose, SLOTS_NOTE, type Action, type ActionResult } from "./contract.ts";
import { call, limitResets, messageOf, readSessions, type Item } from "./env.ts";
import { whoOf, type SessionLite, type Who } from "./facts.ts";
import { workDir } from "./command.ts";
import { fill } from "./placeholders.ts";
import type { Stored as Trigger, Store, StoredFact } from "./store.ts";

/** Everything an action needs of the run it belongs to. */
export type ActionEnv = {
  /** The feature's own context: `ctx.from` is `triggers`, which is what lets it sign a comment. */
  ctx: VerbContext;
  store: Store;
  trigger: Trigger;
  runId: string;
  item: Item;
  projectName: string;
  projectPath: string;
  folders: string[];
  /** The item's facts as the check read them, with what each was before. */
  facts: Record<string, StoredFact>;
  /** Records the items an action is about to touch, so their next evaluation is known as an echo (spec 8). */
  willTouch: (items: { kind: string; id: string }[]) => void;
  /** Publishes a notice. */
  told: (notice: ReturnType<Store["addNotice"]>) => void;
  now: () => string;
  /** When the run began (ISO 8601). */
  runAt: string;
};

/** The values a text may name: the item, its project and the trigger. */
export function valuesFor(env: Pick<ActionEnv, "trigger" | "item" | "projectName">) {
  const { item, trigger } = env;
  const { ticket, session, pull, workspace } = item;
  return {
    "trigger.name": trigger.name,
    "project.name": env.projectName,
    ...(session && { "session.title": session.title, "session.status": session.status }),
    ...(pull && {
      "pull.number": String(pull.number),
      "pull.title": pull.title,
      "pull.state": pull.state,
      "pull.url": pull.url,
    }),
    ...(workspace && {
      "workspace.path": workspace.path,
      "workspace.branch": workspace.branch ?? "",
      "workspace.report": item.report ?? "",
    }),
    ...((pull || workspace) &&
      !ticket && {
        "ticket.key": "",
        "ticket.title": "",
        "ticket.state": "",
        "ticket.category": "",
      }),
    ...(!session &&
      ticket && {
        "ticket.key": ticket.key,
        "ticket.title": ticket.title,
        "ticket.state": ticket.state,
        "ticket.category": ticket.category,
        ...Object.fromEntries(
          Object.entries(ticket.fields).map(([name, value]) => [`ticket.field.${name}`, value]),
        ),
      }),
  };
}

/** The sessions an item stands for: a ticket's, or the session itself. */
export const sessionIdsOf = (item: Item): readonly string[] =>
  item.session ? [item.session.id] : (item.ticket?.sessionIds ?? []);

/** The longest a filled text goes out: a notice or a report, and a ticket comment. */
const SHORT = 1_500;
const COMMENT = 4_000;

const done = (type: string, note: string, sessionId?: string): ActionResult => ({
  type,
  outcome: "done",
  note,
  ...(sessionId ? { sessionId } : {}),
});
const failed = (type: string, note: string): ActionResult => ({ type, outcome: "failed", note });
const skipped = (type: string, note: string): ActionResult => ({ type, outcome: "skipped", note });

/**
 * The call is made as the person, on behalf of the session whose tools wrote the trigger
 * (`startedBy`, and the lead's wakes); `own: false` leaves that session out (a looser job).
 */
const asUser = (env: ActionEnv, own = true) =>
  env.ctx.as?.("user", own && env.trigger.createdBy ? { session: env.trigger.createdBy } : {}) ??
  env.ctx;

/** A job in one of these is at work or waits for the person; 3 per trigger, one per item. */
const LIVE = new Set(["starting", "running", "waiting"]);
export const JOBS_MAX = 3;
const PROMPT = 6_000;
/** A job waiting for a slot looks again this often, and gives up (skipped) after a day. */
const SLOT_POLL_MS = 5 * 60_000;
const SLOT_GIVE_UP_MS = 24 * 60 * 60_000;
/** A held run starts this long after the reset, so the usage window has turned over. */
const RESET_MARGIN_MS = 1000;

async function startSession(env: ActionEnv, action: Extract<Action, { type: "startSession" }>) {
  const { ctx, item, trigger } = env;
  const { ticket } = item;
  const bind = action.bindTicket;
  if (bind && !ticket) return skipped("startSession", "the item has no ticket to bind");
  const jobs = env.store.jobsOf(trigger.id);
  const rooms =
    (jobs.length > 0 || item.session) && ctx.verb?.("rooms.list")
      ? (await call<{ rooms: JobRoom[] }>(ctx, "rooms.list", {})).rooms.map(sessionsOfRoom)
      : [];
  // A member of a room a trigger started is a job's, as the lead's session is: jobs start no jobs.
  if (
    item.session &&
    rooms.some((ids) => ids.includes(item.session!.id) && ids.some(env.store.isJob))
  ) {
    return skipped("startSession", "the session is in a room a trigger started");
  }
  if (jobs.length > 0) {
    const { sessions } = await call<{ sessions: { id: string; status: string }[] }>(
      ctx,
      "sessions.list",
      {},
    );
    const live = new Set(sessions.filter((s) => LIVE.has(s.status)).map((s) => s.id));
    // A room's job is its lead's session: at work while anyone in the room is.
    const atWork = (id: string) =>
      live.has(id) || rooms.some((ids) => ids.includes(id) && ids.some((m) => live.has(m)));
    const mine = jobs.filter((j) => atWork(j.sessionId));
    if (mine.some((j) => j.itemId === item.id)) {
      return skipped("startSession", "its previous job for this item is still at work");
    }
    if (new Set(mine.map((j) => j.sessionId)).size >= JOBS_MAX) {
      // Held like a usage limit: no tries and no budget are used, a freed slot wakes it.
      const now = Date.parse(env.now());
      if (now - Date.parse(env.runAt) > SLOT_GIVE_UP_MS) {
        return skipped(
          "startSession",
          `no job slot freed up in a day; ${JOBS_MAX} jobs stayed at work`,
        );
      }
      return {
        type: "startSession",
        outcome: "pending",
        note: SLOTS_NOTE,
        heldUntil: new Date(now + SLOT_POLL_MS).toISOString(),
      } satisfies ActionResult;
    }
  }
  const resets = await limitResets(ctx, Date.parse(env.now()));
  if (resets !== null) {
    const heldUntil = new Date(resets + RESET_MARGIN_MS).toISOString();
    return {
      type: "startSession",
      outcome: "pending",
      note: `Claude's usage limit holds until ${new Date(resets).toISOString()}`,
      heldUntil,
    } satisfies ActionResult;
  }
  const prompt = fill(action.prompt, valuesFor(env), PROMPT);
  if (!prompt.trim()) return skipped("startSession", "the prompt is empty once filled in");
  const loose = isLoose(action.permissionMode);
  // A looser job starts without the maker's session, so no agent may steer it (ADR 0002).
  const starter = asUser(env, !loose);
  const asked = {
    projectId: item.projectId,
    prompt,
    ...(action.model ? { model: action.model } : {}),
    // Named outright, so the user's start mode never loosens it; a looser mode is set after.
    permissionMode: action.permissionMode === "plan" ? "plan" : "default",
  };
  if (bind) env.willTouch([{ kind: "ticket", id: ticket!.id }]);
  const asRoom = bind && action.as === "room";
  const { session, room, existing } = await call<Started>(
    starter,
    bind ? "tickets.start" : "sessions.start",
    !bind
      ? asked
      : asRoom
        ? { projectId: item.projectId, ticketId: ticket!.id, as: "room", prompt }
        : { ...asked, ticketId: ticket!.id, as: "session" },
  );
  if (room && existing) {
    return skipped("startSession", `${ticket!.key} already has an open room: ${room.title}`);
  }
  if (room) return roomStarted(env, room);
  if (!session) throw new Error("tickets.start answered no session");
  env.willTouch([{ kind: "session", id: session.id }]);
  env.store.addJob(trigger.id, item.id, session.id, Date.parse(env.now()));
  let note = `started session ${session.id}`;
  if (loose) {
    try {
      await call(asUser(env, false), "sessions.setPermissionMode", {
        id: session.id,
        mode: action.permissionMode,
      });
    } catch (error) {
      // The session runs, asking as in default mode: the safe side.
      note += `; it runs in the default mode: ${messageOf(error)}`;
    }
  }
  return { ...done("startSession", note, session.id), sessionIds: [session.id] };
}

type JobRoom = { members: { sessionId: string | null }[] };
const sessionsOfRoom = (room: JobRoom) =>
  room.members.flatMap((m) => (m.sessionId ? [m.sessionId] : []));

/** What a start answers: sessions.start a session, tickets.start a session or a room. */
type Started = {
  session?: { id: string };
  room?: { id: string; title: string; members: { name: string; sessionId: string | null }[] };
  existing?: boolean;
};

/** A room started on the ticket: its lead's session is the job the caps and the runs know. */
function roomStarted(env: ActionEnv, room: NonNullable<Started["room"]>): ActionResult {
  const note = `started room ${room.id}`;
  const lead = room.members.find((m) => m.name === "lead")?.sessionId;
  if (!lead) return done("startSession", note);
  env.willTouch([{ kind: "session", id: lead }]);
  env.store.addJob(env.trigger.id, env.item.id, lead, Date.parse(env.now()));
  return { ...done("startSession", note, lead), sessionIds: [lead] };
}

async function moveTicket(env: ActionEnv, action: Extract<Action, { type: "moveTicket" }>) {
  const { ticket, session } = env.item;
  if (!ticket) return skipped("moveTicket", "the item has no ticket to move");
  if (ticket.state === action.state) {
    return done("moveTicket", `${ticket.key} is already in ${action.state}`);
  }
  env.willTouch([
    { kind: "ticket", id: ticket.id },
    ...(session ? [{ kind: "session", id: session.id }] : []),
    ...(env.item.kind === "pull" || env.item.kind === "workspace"
      ? [{ kind: env.item.kind, id: env.item.id }]
      : []),
  ]);
  // From the feature's own context, signed as the trigger: a live source's `agentsWrite` applies.
  await call(env.ctx, "tickets.update", {
    projectId: ticket.projectId,
    ticketId: ticket.id,
    state: action.state,
    trigger: env.trigger.name,
  });
  return done("moveTicket", `moved ${ticket.key} to ${action.state}`);
}

async function notify(env: ActionEnv, action: Extract<Action, { type: "notify" }>) {
  const text = fill(action.text, valuesFor(env), SHORT);
  const notice = env.store.addNotice(
    { triggerId: env.trigger.id, projectId: env.item.projectId, runId: env.runId, text },
    env.now(),
  );
  env.told(notice);
  return done("notify", "told the person");
}

async function reportToLead(env: ActionEnv, action: Extract<Action, { type: "reportToLead" }>) {
  if (!env.ctx.verb?.("lead.report")) {
    return failed("reportToLead", "the lead feature is off");
  }
  const text = fill(action.text, valuesFor(env), SHORT);
  const { told, reason } = await call<{ told: boolean; reason?: string }>(env.ctx, "lead.report", {
    projectId: env.item.projectId,
    runId: env.runId,
    trigger: env.trigger.name,
    text,
  });
  return told
    ? done("reportToLead", "the lead hears it in its next wake")
    : ({
        type: "reportToLead",
        outcome: "skipped",
        note: reason ?? "the lead isn't told",
      } as const);
}

async function comment(env: ActionEnv, action: Extract<Action, { type: "comment" }>) {
  const ticket = env.item.session ? undefined : env.item.ticket;
  if (!ticket) {
    return env.item.pull || env.item.workspace
      ? skipped("comment", "the item has no ticket to comment on")
      : failed("comment", "only a ticket can be commented on");
  }
  env.willTouch([{ kind: "ticket", id: ticket.id }]);
  // From the feature's own context, never `as("user")`: that would sign it as the person.
  await call(env.ctx, "tickets.comment", {
    projectId: ticket.projectId,
    ticketId: ticket.id,
    text: fill(action.text, valuesFor(env), COMMENT),
    trigger: env.trigger.name,
  });
  return done("comment", `commented on ${ticket.key}`);
}

async function removeWorkspace(
  env: ActionEnv,
  action: Extract<Action, { type: "removeWorkspace" }>,
) {
  const w = env.item.workspace;
  if (!w) return skipped("removeWorkspace", "the item has no workspace");
  // What the verb would refuse and can be told now is no failure: the item stays for the person.
  const why = removalPlan(w, action);
  if (why) return skipped("removeWorkspace", why);
  env.willTouch([{ kind: "workspace", id: w.id }]);
  // The verb is the person's (approve); the trigger is theirs once approved, so it asks as them (ADR 0015).
  // With `ask`, uncommitted changes put the removal to the person instead of refusing (ADR 0018).
  const { removed, report } = await call<{ removed: boolean; asked: boolean; report?: string }>(
    asUser(env),
    "workspaces.remove",
    {
      projectId: env.item.projectId,
      workspaceId: w.id,
      requireMerged: action.requireMerged,
      ask: true,
      askedBy: env.trigger.name.slice(0, 100),
    },
  );
  // Asked, or kept by the person: nothing was removed, so the later actions are skipped as for any skip.
  if (!removed) return skipped("removeWorkspace", report ?? "the workspace wasn't removed");
  return done("removeWorkspace", report ?? `removed ${w.path}`);
}

/**
 * Why a workspace would not be removed, from what was read of it (the action and the dry run
 * read it alike), or undefined. Uncommitted changes aren't one: the verb asks the person (ADR 0018). The verb checks again under its lock; a refusal there is a failure.
 */
export function removalPlan(
  w: NonNullable<Item["workspace"]>,
  a: { requireMerged: boolean; worktreeOnly: boolean },
): string | undefined {
  if (a.worktreeOnly && w.kind !== "worktree") {
    return "a custom workspace is left alone (worktrees only)";
  }
  if (w.session) return `the session "${w.session.title}" runs in it`;
  if (a.requireMerged && !w.mergeOk) {
    return `its branch isn't merged${w.merged === null ? " (or that can't be told)" : ""} and its pull request isn't`;
  }
  return undefined;
}

/** What a stop or an archive does to each of an item's sessions, from what was read of them (spec 6). */
export type Plan = {
  /** To stop (when not stopped already), then archive when the action archives. */
  act: { id: string; stop: boolean }[];
  midTurn: string[];
  waiting: string[];
};

/**
 * One classifier for the action and the dry run: the lead's and rooms' sessions, archived
 * ones (for an archive) and stopped ones (for a stop) are skipped; a session mid-turn waits;
 * one waiting for the person is left alone unless `includeWaiting`.
 */
export function planOf(
  item: Item,
  sessions: readonly SessionLite[],
  who: Who,
  action: { type: "stopSessions" | "archiveSessions"; includeWaiting?: boolean },
): Plan {
  const archive = action.type === "archiveSessions";
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const plan: Plan = { act: [], midTurn: [], waiting: [] };
  for (const id of sessionIdsOf(item)) {
    const s = byId.get(id);
    if (!s || whoOf(s, who) === "lead" || whoOf(s, who) === "room member") continue;
    if (archive ? s.archivedAt : s.status === "stopped") continue;
    if (s.status === "running" || s.status === "starting") plan.midTurn.push(id);
    else if (s.status === "waiting" && !action.includeWaiting) plan.waiting.push(id);
    else plan.act.push({ id, stop: s.status !== "stopped" });
  }
  return plan;
}

/**
 * Stops the item's sessions that can be stopped now, and with `archive` archives them too
 * (stopped ones straight away); a session mid-turn is left for a retry. Each call asks the
 * host to refuse a session that went busy since it was read (`ifIdle`): that one waits too.
 */
async function windDown(
  env: ActionEnv,
  action: Extract<Action, { type: "stopSessions" | "archiveSessions" }>,
): Promise<ActionResult> {
  const { ctx, item } = env;
  const { sessions, who } = await readSessions(ctx, item.projectId);
  if (!who) throw new Error("couldn't tell which sessions are the lead's or a room's");
  const plan = planOf(item, sessions, who, action);
  const stopped: string[] = [];
  const archived: string[] = [];
  const midTurn = [...plan.midTurn];
  const waiting = [...plan.waiting];
  const problems: string[] = [];
  const user = asUser(env);
  for (const { id, stop } of plan.act) {
    env.willTouch([
      ...(item.session || !item.ticket ? [] : [{ kind: "ticket", id: item.ticket.id }]),
      { kind: "session", id },
    ]);
    try {
      // The host refuses (`refused`) a session that went busy since it was read.
      const asked = { id, ifIdle: true, includeWaiting: !!action.includeWaiting };
      if (stop) {
        const out = await call<{ refused?: string }>(user, "sessions.stop", asked);
        if (out.refused) {
          (out.refused === "mid-turn" ? midTurn : waiting).push(id);
          continue;
        }
        stopped.push(id);
      }
      if (action.type === "archiveSessions") {
        const out = await call<{ refused?: string }>(user, "sessions.archive", asked);
        if (out.refused) (out.refused === "mid-turn" ? midTurn : waiting).push(id);
        else archived.push(id);
      }
    } catch (error) {
      problems.push(`${id}: ${messageOf(error)}`);
    }
  }
  const parts = [
    ...(action.type === "archiveSessions" ? [`archived ${archived.length}`] : []),
    `stopped ${stopped.length}`,
    ...(waiting.length > 0 ? [`left ${waiting.length} waiting for the person`] : []),
    ...(midTurn.length > 0 ? [`${midTurn.length} mid-turn, to try again`] : []),
    ...problems,
  ];
  const outcome = problems.length > 0 ? "failed" : midTurn.length > 0 ? "pending" : "done";
  const sessionIds = [...new Set([...stopped, ...archived])];
  return { type: action.type, outcome, note: parts.join("; "), sessionIds };
}

/** A script's answer kept as the note: its first lines. */
const NOTE_LINES = 3;
const NOTE_MAX = 500;

/**
 * The person's own pinned command (spec 6). The gate has just checked the pin; the item goes to it as
 * JSON on standard input, never in the arguments. No cause rows: what a script changes is unknown,
 * and the pacing limits bound a loop.
 */
async function script(env: ActionEnv, action: Extract<Action, { type: "script" }>) {
  const pin = env.trigger.commands[action.id];
  if (!pin) return failed("script", "no command set");
  const { item, facts } = env;
  const values = (pick: (f: StoredFact) => StoredFact["value"] | undefined) =>
    Object.fromEntries(
      Object.entries(facts).flatMap(([k, f]) => (pick(f) === undefined ? [] : [[k, pick(f)]])),
    );
  const stdin = JSON.stringify({
    protocol: 1,
    trigger: { id: env.trigger.id, name: env.trigger.name },
    item: { kind: item.kind, id: item.id, facts: values((f) => f.value) },
    previous: values((f) => f.previous),
    project: { id: item.projectId, name: env.projectName, path: env.projectPath },
  });
  // A folder of dev-hub's own, never the project's (an agent writes there). The project's path is on stdin.
  const cwd = workDir(env.trigger.id);
  try {
    await mkdir(cwd, { recursive: true });
    const inside = await projectOf(cwd, env.folders);
    if (inside)
      return failed("script", `its working folder ${cwd} is inside the project ${inside}`);
    const r = await runPersonCommand({
      // The file the gate has just checked, by its real path.
      command: pin.files[0]!.path,
      args: pin.args,
      cwd,
      notUnder: env.folders,
      env: { DEV_HUB_TRIGGER: env.trigger.id },
      stdin,
      timeoutMs: action.timeoutSec * 1000,
      maxBytes: COMMAND_MAX_BYTES,
    });
    if (r.code !== 0) {
      const why = firstLine(r.stderr);
      return failed("script", `exited with code ${r.code}${why ? `: ${why}` : ""}`);
    }
    const lines = r.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    return done(
      "script",
      lines.slice(0, NOTE_LINES).join(" / ").slice(0, NOTE_MAX) || "ran, no output",
    );
  } catch (error) {
    if (error instanceof CommandError) return failed("script", error.message);
    throw error;
  }
}

/** Runs one action; what it throws is its failure, never the run's crash. */
export async function runAction(env: ActionEnv, action: Action): Promise<ActionResult> {
  try {
    switch (action.type) {
      case "notify":
        return await notify(env, action);
      case "reportToLead":
        return await reportToLead(env, action);
      case "comment":
        return await comment(env, action);
      case "stopSessions":
      case "archiveSessions":
        return await windDown(env, action);
      case "startSession":
        return await startSession(env, action);
      case "moveTicket":
        return await moveTicket(env, action);
      case "removeWorkspace":
        return await removeWorkspace(env, action);
      case "script":
        return await script(env, action);
    }
  } catch (error) {
    return failed(action.type, messageOf(error));
  }
}
