// The triggers UI's pure parts (live-data-ui: the test seam): how hub events
// change the two stores, the sentence a trigger reads as, the diff against
// what the person last approved, how notices fold into cards, the form's
// draft and the words for times. No React, DOM or socket.

import {
  commandLineText,
  remove,
  upsert,
  type Condition,
  type HubEvent,
  type ItemState,
} from "@dev-hub/core/client";
import type {
  ActionType,
  Kind,
  Notice,
  PermissionMode,
  Run,
  Trigger,
  TriggersEvent,
} from "../contract.ts";
import {
  HELD_FOR_MAX,
  isLoose,
  RUNS_PER_HOUR,
  SCRIPT_TIMEOUT_DEFAULT,
  SCRIPT_TIMEOUT_MAX,
} from "../contract.ts";
import { agentWritten } from "../placeholders.ts";

export function applyTriggerEvent(state: ItemState<Trigger>, event: HubEvent): ItemState<Trigger> {
  const e = event as TriggersEvent;
  if (e.type === "triggers.upserted") return upsert(state, e.trigger.id, e.trigger);
  if (e.type === "triggers.removed") return remove(state, e.id);
  return state;
}

/** Undismissed notices only: a dismissed one, or one of a deleted trigger, leaves. */
export function applyNoticeEvent(state: ItemState<Notice>, event: HubEvent): ItemState<Notice> {
  const e = event as TriggersEvent;
  if (e.type === "triggers.notice") {
    return e.notice.dismissed ? remove(state, e.notice.id) : upsert(state, e.notice.id, e.notice);
  }
  if (e.type === "triggers.removed") {
    let next = state;
    for (const [id, n] of state.items) if (n.triggerId === e.id) next = remove(next, id);
    return next;
  }
  return state;
}

/** A newest-first run list with the trigger's latest run in it; the same list when it already is. */
export function runsWith(runs: readonly Run[], last: Run | null): readonly Run[] {
  if (!last) return runs;
  const at = runs.findIndex((r) => r.id === last.id);
  if (at === -1) return [last, ...runs];
  const old = runs[at]!;
  const same =
    old.at === last.at &&
    old.outcome === last.outcome &&
    old.note === last.note &&
    old.actions.length === last.actions.length &&
    old.actions.every((a, i) => a.outcome === last.actions[i]!.outcome);
  return same ? runs : runs.map((r) => (r.id === last.id ? last : r));
}

// ---- Words ---------------------------------------------------------------------------

/** Minutes as the form's amount and the biggest unit that divides them. */
export function heldParts(minutes: number): Pick<Draft, "heldAmount" | "heldUnit"> {
  if (minutes > 0 && minutes % 1440 === 0) {
    return { heldAmount: String(minutes / 1440), heldUnit: "days" };
  }
  if (minutes > 0 && minutes % 60 === 0) {
    return { heldAmount: String(minutes / 60), heldUnit: "hours" };
  }
  return { heldAmount: String(minutes), heldUnit: "minutes" };
}

/** Minutes as the biggest whole unit: 90 → "90 min", 120 → "2 hours", 1440 → "1 day". */
export function durationLabel(minutes: number): string {
  const { heldAmount, heldUnit } = heldParts(minutes);
  if (heldUnit === "minutes") return `${heldAmount} min`;
  return `${heldAmount} ${heldAmount === "1" ? heldUnit.slice(0, -1) : heldUnit}`;
}

/** A server's reason (lower case, no full stop) as a sentence. */
export const asSentence = (text: string) => {
  const t = text.trim();
  return t ? `${t[0]!.toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? "" : "."}` : t;
};

/** What a subject is called when the catalogue isn't at hand: its name, "field.plan" as "plan". */
export const subjectLabel = (name: string, labels: Labels = {}) =>
  (labels[name] ?? name.replace(/^field\./, "").replace(/^previous\./, "previous ")).toLowerCase();

/** A subject's name to what people call it (from the catalogue). */
export type Labels = Record<string, string>;

/** Each action as the end of "dev-hub will …"; the diff and the sentence both read it. */
const ACTION_PHRASE: Record<ActionType, string | { ticket: string; session: string }> = {
  notify: "tell me",
  reportToLead: "tell the lead",
  comment: "comment on it",
  stopSessions: { ticket: "stop its sessions", session: "stop it" },
  archiveSessions: { ticket: "archive its sessions", session: "archive it" },
  startSession: "start a session",
  moveTicket: "move the ticket",
  removeWorkspace: "remove the workspace",
  script: "run my script",
};

/** What people call each kind of item. */
export const KIND_NOUN: Record<Kind, string> = {
  ticket: "ticket",
  session: "session",
  pull: "pull request",
  workspace: "workspace",
};

type ActionLike = {
  type: ActionType;
  text?: string;
  includeWaiting?: boolean;
  prompt?: string;
  permissionMode?: PermissionMode;
  model?: string;
  bindTicket?: boolean;
  as?: "session" | "room";
  state?: string;
  requireMerged?: boolean;
  worktreeOnly?: boolean;
  /** A script's limit, and (in the diff) its pinned command; null: none set. */
  timeoutSec?: number | string;
  pin?: { command: string; args: string[]; fingerprint: string } | null;
};
/** On a session the sessions are "it": "stop it", "archive it, even if it waits for me". */
function actionPhrase(a: ActionLike, kind = "ticket"): string {
  if (a.type === "startSession" && a.as === "room") {
    return `start a room on ${kind !== "ticket" ? "its" : "the"} ticket, its members in my start mode`;
  }
  if (a.type === "startSession") {
    // Everything an approval hangs on shows, so a flipped option reads differently.
    return (
      `start a session in ${a.permissionMode ?? "default"} mode` +
      (a.bindTicket ? ` as work on ${kind !== "ticket" ? "its" : "the"} ticket` : "") +
      (a.model ? ` with ${a.model}` : "")
    );
  }
  if (a.type === "moveTicket") {
    return `move ${kind !== "ticket" ? "its ticket" : "it"} to ${a.state || "a state"}`;
  }
  if (a.type === "removeWorkspace") {
    // Both options always show, so a flipped one reads differently in the diff.
    return (
      "remove the workspace (" +
      `${a.requireMerged === false ? "merged or not" : "only if merged"}, ` +
      `${a.worktreeOnly === false ? "custom ones too" : "worktrees only"})`
    );
  }
  if (a.type === "script" && "pin" in a) {
    // Only the diff and the approval know the command: the form's sentence stays short.
    const command = a.pin
      ? `${commandLineText(a.pin.command, a.pin.args)}, pin ${a.pin.fingerprint.slice(0, 8)}`
      : "no command set";
    return `run my script (${command}${a.timeoutSec ? `, at most ${a.timeoutSec} s` : ""})`;
  }
  const phrase = ACTION_PHRASE[a.type];
  if (typeof phrase === "string") return phrase;
  const own = kind === "session";
  const text = own ? phrase.session : phrase.ticket;
  return a.includeWaiting ? `${text}, even ${own ? "if it waits" : "those waiting"} for me` : text;
}

/** An action for the diff: "Tell me: “text”". */
const actionLine = (a: ActionLike, kind = "ticket") => {
  const phrase = actionPhrase(a, kind);
  const text = a.text ?? a.prompt;
  return `${phrase[0]!.toUpperCase()}${phrase.slice(1)}${text ? `: “${text}”` : ""}`;
};

/** State, category, status and who read as the item itself: "is done", not "'s category is done". */
const BARE = new Set(["state", "category", "status", "who", "checks", "review", "attention"]);

/** One condition after "a ticket": "is done", "has no plan". `held` says "has been" for "is". */
function conditionPhrase(c: Condition, first: boolean, held: boolean, labels: Labels): string {
  const label = subjectLabel(c.on, labels);
  const be = (neg: boolean) => (held ? (neg ? "hasn't been" : "has been") : neg ? "isn't" : "is");
  if ("empty" in c) {
    const verb = held ? "has had" : "has";
    return c.empty ? `${verb} no ${label}` : `${verb} a ${label}`;
  }
  const neg = "not" in c;
  const value = "is" in c ? c.is : c.not;
  if (BARE.has(c.on)) return `${be(neg)} ${value}`;
  return `${first ? "'s" : "its"} ${label} ${be(neg)} ${value}`;
}

/** One condition on its own, for the diff: "Ticket is done". */
export function conditionText(c: Condition, labels: Labels = {}, kind = "ticket"): string {
  const p = conditionPhrase(c, true, false, labels);
  const noun = KIND_NOUN[kind as Kind] ?? kind;
  return `${noun[0]!.toUpperCase()}${noun.slice(1)}${p.startsWith("'s") ? "" : " "}${p}`;
}

type SentenceInput = {
  kind: string;
  conditions: readonly Condition[];
  heldForMin: number;
  actions: readonly ActionLike[];
};

/**
 * The trigger as a sentence: "In billing-api: when a ticket has been done for
 * 30 min, stop its sessions and tell me." Without a hold it reads "As soon as
 * a ticket is done, …". `scope` is a project's name or "all projects".
 */
export function sentenceOf(t: SentenceInput, labels: Labels = {}, scope?: string): string {
  const held = t.heldForMin > 0;
  const [first = "exists", ...rest] = t.conditions.map((c, i) =>
    conditionPhrase(c, i === 0, held, labels),
  );
  const condition = [
    first.startsWith("'s") ? first : ` ${first}`,
    ...rest.map((p) => ` and ${p}`),
  ].join("");
  const when = held ? "When" : "As soon as";
  const duration = held ? ` for ${durationLabel(t.heldForMin)}` : "";
  const does =
    t.actions.length === 0 ? "do nothing" : joined(t.actions.map((a) => actionPhrase(a, t.kind)));
  const body = `a ${KIND_NOUN[t.kind as Kind] ?? t.kind}${condition}${duration}, ${does}.`;
  return scope ? `In ${scope}: ${when.toLowerCase()} ${body}` : `${when} ${body}`;
}

const joined = (parts: string[]) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

// ---- The diff against what the person last approved ----------------------------------------

export type DiffRow = { part: string; was: string[] | null; now: string[] };

type Shape = {
  kind?: string;
  name?: string;
  projectId?: string | null;
  conditions?: Condition[];
  heldForMin?: number;
  actions?: ActionLike[];
  allowYoursAll?: boolean;
};

const PARTS: Record<string, string> = {
  name: "Name",
  projectId: "Scope",
  conditions: "Conditions",
  heldForMin: "Held for",
  actions: "Actions",
  allowYoursAll: "In all projects",
};

/**
 * What switching on would approve that the person has not approved yet. `changes`
 * is `triggers.get`'s list of the parts that differ from the approved definition
 * (all of them for a trigger never approved: `was` is then null).
 */
export function diffOf(
  approved: Record<string, unknown> | null,
  trigger: Shape,
  changes: readonly string[],
  projectName: (id: string | null) => string = (id) => id ?? "All projects",
): DiffRow[] {
  const lines = (d: Shape, key: string): string[] => {
    if (key === "name") return [d.name ?? ""];
    if (key === "projectId") return [projectName(d.projectId ?? null)];
    if (key === "conditions") {
      return (d.conditions ?? []).map((c) => conditionText(c, {}, trigger.kind ?? "ticket"));
    }
    if (key === "allowYoursAll") {
      return [d.allowYoursAll ? "My own actions may run in every project" : "Not allowed"];
    }
    if (key === "heldForMin") return [d.heldForMin ? durationLabel(d.heldForMin) : "acts at once"];
    return (d.actions ?? []).map((a) => actionLine(a, trigger.kind ?? "ticket"));
  };
  return changes
    .filter((key) => key in PARTS)
    .map((key) => ({
      part: PARTS[key]!,
      was: approved ? lines(approved as Shape, key) : null,
      now: lines(trigger, key),
    }));
}

// ---- Needs you: notices fold per trigger ----------------------------------------------------

export type CardEntry = { id: string; since: string };

/**
 * The cards of Needs you: one per trigger with undismissed notices, by the
 * time of its oldest notice (a card keeps its place while more arrive).
 * `prev` comes back when nothing changed, so the deck re-reads nothing.
 */
export function cardsOf(
  state: ItemState<Notice>,
  prev: readonly CardEntry[] = [],
): readonly CardEntry[] {
  const since = new Map<string, string>();
  for (const n of state.items.values()) {
    const at = since.get(n.triggerId);
    if (at === undefined || n.at < at) since.set(n.triggerId, n.at);
  }
  const next = [...since].map(([id, at]) => ({ id, since: at }));
  next.sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
  const same =
    next.length === prev.length &&
    next.every((e, i) => e.id === prev[i]!.id && e.since === prev[i]!.since);
  return same ? prev : next;
}

/** One trigger's notices, newest first, for its card. */
export function noticesOf(state: ItemState<Notice>, triggerId: string): Notice[] {
  return [...state.items.values()]
    .filter((n) => n.triggerId === triggerId)
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}

// ---- The form's draft --------------------------------------------------------------------

export type DraftAction = {
  /** Kept from the stored action so its pins stay; empty for a new one. */
  id: string;
  type: ActionType;
  text: string;
  includeWaiting: boolean;
  /** startSession's first message, mode, model and whether it binds the ticket; moveTicket's state. */
  prompt: string;
  permissionMode: PermissionMode;
  model: string;
  bindTicket: boolean;
  /** How a bound job starts its ticket. */
  as: "session" | "room";
  state: string;
  /** removeWorkspace's options. */
  requireMerged: boolean;
  worktreeOnly: boolean;
  /** script's time limit in seconds, as typed. */
  timeoutSec: string;
};

export const ALL_PROJECTS = "all";

/** The form's fields, as typed. */
export type Draft = {
  name: string;
  kind: Kind;
  /** A project's id, or `ALL_PROJECTS`; empty is not chosen yet. */
  scope: string;
  conditions: Condition[];
  heldAmount: string;
  heldUnit: "minutes" | "hours" | "days";
  actions: DraftAction[];
  maxPerHour: string;
  /** The opt-in to run the person's own kinds of action in every project (all-projects scope only). */
  allowYoursAll: boolean;
};

export const NEW_DRAFT: Draft = {
  name: "",
  kind: "ticket",
  scope: "",
  conditions: [],
  heldAmount: "0",
  heldUnit: "minutes",
  actions: [],
  maxPerHour: String(RUNS_PER_HOUR),
  allowYoursAll: false,
};

const UNIT_MINUTES = { minutes: 1, hours: 60, days: 1440 } as const;

/** The draft's held-for time in minutes (0 while the amount isn't a number). */
export const heldMinutes = (d: Pick<Draft, "heldAmount" | "heldUnit">): number =>
  Number(d.heldAmount) * UNIT_MINUTES[d.heldUnit] || 0;

export const draftAction = (type: ActionType, kind: Kind = "ticket"): DraftAction => ({
  id: "",
  type,
  text: "",
  includeWaiting: false,
  prompt: "",
  permissionMode: "default",
  model: "",
  // On a ticket the job is work on that ticket, unless the person unticks it.
  bindTicket: type === "startSession" && kind === "ticket",
  as: "session",
  state: "",
  requireMerged: true,
  worktreeOnly: true,
  timeoutSec: String(SCRIPT_TIMEOUT_DEFAULT),
});

type StoredAction = Partial<Omit<DraftAction, "id" | "type" | "timeoutSec">> & {
  id?: string;
  type: ActionType;
  timeoutSec?: number;
};
const draftActionOf = (a: StoredAction): DraftAction => ({
  ...draftAction(a.type),
  ...a,
  id: a.id ?? "",
  as: a.as ?? "session",
  model: a.model ?? "",
  timeoutSec: String(a.timeoutSec ?? SCRIPT_TIMEOUT_DEFAULT),
});

export function draftOf(t: Trigger): Draft {
  return {
    name: t.name,
    kind: t.kind,
    scope: t.projectId ?? ALL_PROJECTS,
    conditions: t.conditions as Condition[],
    ...heldParts(t.heldForMin),
    actions: t.actions.map(draftActionOf),
    maxPerHour: String(t.maxPerHour),
    allowYoursAll: t.allowYoursAll,
  };
}

/** A preset (triggers.catalogue's `draft`) as a form draft. */
export function draftOfPreset(preset: { name: string; draft: Record<string, unknown> }): Draft {
  const d = preset.draft as {
    kind: Kind;
    conditions: Condition[];
    heldForMin: number;
    actions: StoredAction[];
  };
  return {
    ...NEW_DRAFT,
    name: preset.name,
    kind: d.kind,
    conditions: d.conditions,
    ...heldParts(d.heldForMin),
    actions: d.actions.map(draftActionOf),
  };
}

/**
 * What the editor warns about in an action (not blocking, spec 6, 7): agent-written text in a
 * looser-mode job's prompt, and that a move can loop and reaches a linked source.
 */
export function actionWarnings(
  a: Pick<DraftAction, "type" | "prompt" | "permissionMode" | "bindTicket">,
  placeholders: readonly { name: string; agentWritable?: boolean }[],
): string[] {
  if (a.type === "moveTicket") {
    return [
      "Moving a ticket can start a loop when another trigger watches the state it moves to " +
        "(they stop 3 steps deep and pause). On a ticket kept in step with a source such as " +
        "Linear, the move is sent there too.",
    ];
  }
  if (a.type !== "startSession" || !isLoose(a.permissionMode)) return [];
  const names = agentWritten(a.prompt, placeholders);
  return [
    ...(names.length === 0
      ? []
      : [
          `The prompt uses ${names.map((n) => `{${n}}`).join(", ")}, which an agent can write, ` +
            `and the job runs in ${a.permissionMode} mode: whoever writes it steers the job.`,
        ]),
    ...(a.bindTicket
      ? [
          `In ${a.permissionMode} mode the job reads the ticket's title, fields and comments, ` +
            "which an agent can write: whoever writes them steers the job.",
        ]
      : []),
  ];
}

const TEXT_ACTIONS: ActionType[] = ["notify", "reportToLead", "comment"];
export const hasText = (type: ActionType) => TEXT_ACTIONS.includes(type);

export type TriggerFields = {
  name: string;
  kind: Kind;
  conditions: Condition[];
  heldForMin: number;
  actions: Record<string, unknown>[];
  maxPerHour: number;
  allowYoursAll?: boolean;
};

/** The draft as the verbs' input, or what is missing. `projectId` is for the caller to place. */
export function inputOf(draft: Draft): { input?: TriggerFields; error?: string } {
  const name = draft.name.trim();
  if (!name) return { error: "Give the trigger a name." };
  if (!draft.scope) return { error: "Choose a project, or all projects." };
  if (draft.conditions.length === 0) return { error: "Add at least one condition." };
  if (draft.conditions.some((c) => ("is" in c && c.is === "") || ("not" in c && c.not === ""))) {
    return { error: "Give every condition a value." };
  }
  const amount = Number(draft.heldAmount);
  const heldForMin = heldMinutes(draft);
  if (!Number.isInteger(amount) || amount < 0) {
    return { error: "“For at least” is a whole number, 0 to act at once." };
  }
  if (heldForMin > HELD_FOR_MAX) return { error: "“For at least” is 30 days at most." };
  if (draft.actions.length === 0) return { error: "Add at least one action." };
  const perHour = Number(draft.maxPerHour);
  if (!Number.isInteger(perHour) || perHour < 1 || perHour > RUNS_PER_HOUR) {
    return { error: `Runs per hour is a whole number from 1 to ${RUNS_PER_HOUR}.` };
  }
  const actions: Record<string, unknown>[] = [];
  for (const a of draft.actions) {
    const id = a.id ? { id: a.id } : {};
    if (a.type === "stopSessions" || a.type === "archiveSessions") {
      actions.push({ ...id, type: a.type, includeWaiting: a.includeWaiting });
    } else if (a.type === "moveTicket") {
      if (!a.state) return { error: "Choose the state to move the ticket to." };
      actions.push({ ...id, type: a.type, state: a.state });
    } else if (a.type === "removeWorkspace") {
      actions.push({
        ...id,
        type: a.type,
        requireMerged: a.requireMerged,
        worktreeOnly: a.worktreeOnly,
      });
    } else if (a.type === "script") {
      const timeoutSec = Number(a.timeoutSec);
      if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > SCRIPT_TIMEOUT_MAX) {
        return {
          error: `A script's time limit is a whole number of seconds, 1 to ${SCRIPT_TIMEOUT_MAX}.`,
        };
      }
      actions.push({ ...id, type: a.type, timeoutSec });
    } else if (a.type === "startSession") {
      if (!a.prompt.trim()) return { error: "Write the prompt of the session to start." };
      actions.push({
        ...id,
        type: a.type,
        prompt: a.prompt.trim(),
        permissionMode: a.permissionMode,
        bindTicket: a.bindTicket,
        // Always said: what is saved is what the form showed (ADR 0014).
        ...(a.bindTicket ? { as: a.as } : {}),
        ...(a.model.trim() ? { model: a.model.trim() } : {}),
      });
    } else {
      if (!a.text.trim()) return { error: "Write the text of every action that has one." };
      actions.push({ ...id, type: a.type, text: a.text.trim() });
    }
  }
  return {
    input: {
      name,
      kind: draft.kind,
      conditions: draft.conditions,
      heldForMin,
      actions,
      maxPerHour: perHour,
      ...(draft.scope === ALL_PROJECTS ? { allowYoursAll: draft.allowYoursAll } : {}),
    },
  };
}

/** Condition subject names and values that the project no longer offers (shown as "gone"). */
export function staleOf(
  conditions: readonly Condition[],
  subjects: readonly { name: string; values?: string[] }[],
): ReadonlySet<string> {
  const stale = new Set<string>();
  for (const c of conditions) {
    const s = subjects.find((x) => x.name === c.on);
    if (!s) {
      stale.add(c.on);
      continue;
    }
    const value = "is" in c ? c.is : "not" in c ? c.not : "";
    if (value && s.values && !s.values.includes(value)) stale.add(value);
  }
  return stale;
}

// ---- Times -----------------------------------------------------------------------------

const MINUTE = 60_000;

/** A time near now in a few words: "5 min ago", "in 20 min", "3 h ago", "2 d ago". */
export function agoLabel(iso: string, now: number): string {
  const minutes = Math.round((new Date(iso).getTime() - now) / MINUTE);
  if (minutes === 0) return "now";
  const n = Math.abs(minutes);
  const span =
    n < 60 ? `${n} min` : n < 1440 ? `${Math.round(n / 60)} h` : `${Math.round(n / 1440)} d`;
  return minutes > 0 ? `in ${span}` : `${span} ago`;
}

// ---- The page's items --------------------------------------------------------------------

/** The Settings page's item for a new trigger, optionally in a project or from a preset. */
export const NEW_TRIGGER = "new";

export function newItem(options: { project?: string; preset?: string } = {}): string {
  const q = new URLSearchParams();
  if (options.project) q.set("project", options.project);
  if (options.preset) q.set("preset", options.preset);
  const text = q.toString();
  return text ? `${NEW_TRIGGER}?${text}` : NEW_TRIGGER;
}

export type PageItem =
  | { kind: "list" }
  | { kind: "new"; project?: string; preset?: string }
  | { kind: "one"; id: string };

export function readItem(item: string | undefined): PageItem {
  if (!item) return { kind: "list" };
  if (item === NEW_TRIGGER || item.startsWith(`${NEW_TRIGGER}?`)) {
    const q = new URLSearchParams(item.slice(NEW_TRIGGER.length + 1));
    return {
      kind: "new",
      ...(q.get("project") ? { project: q.get("project")! } : {}),
      ...(q.get("preset") ? { preset: q.get("preset")! } : {}),
    };
  }
  return { kind: "one", id: item };
}
