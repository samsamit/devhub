// The triggers UI's pure parts: events, the sentence, the diff, the card folding and the draft.

import { emptyState, fromItems } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import type { Notice, Run, Trigger } from "../contract.ts";
import {
  agoLabel,
  asSentence,
  applyNoticeEvent,
  applyTriggerEvent,
  cardsOf,
  conditionText,
  diffOf,
  actionWarnings,
  draftAction,
  draftOf,
  draftOfPreset,
  durationLabel,
  heldParts,
  inputOf,
  newItem,
  noticesOf,
  readItem,
  runsWith,
  sentenceOf,
  staleOf,
  ALL_PROJECTS,
  type Draft,
} from "./apply.ts";

const trigger = (id: string, extra: Partial<Trigger> = {}): Trigger => ({
  id,
  projectId: "p1",
  name: `Trigger ${id}`,
  kind: "ticket",
  conditions: [{ on: "category", is: "done" }],
  heldForMin: 30,
  actions: [{ id: "a1", type: "stopSessions", includeWaiting: false }],
  state: "off",
  pausedReason: null,
  definitionHash: "h",
  approved: false,
  approvedAt: null,
  maxPerHour: 20,
  allowYoursAll: false,
  updatedBy: "person",
  createdAt: "2026-12-14T09:00:00.000Z",
  updatedAt: "2026-12-14T09:00:00.000Z",
  lastRun: null,
  ...extra,
});
const notice = (
  id: string,
  triggerId: string,
  at: string,
  extra: Partial<Notice> = {},
): Notice => ({
  id,
  triggerId,
  triggerName: `Trigger ${triggerId}`,
  projectId: "p1",
  runId: "r",
  text: `text ${id}`,
  at,
  dismissed: false,
  ...extra,
});
const run = (id: string, extra: Partial<Run> = {}): Run => ({
  id,
  triggerId: "a",
  projectId: "p1",
  at: "2026-12-14T09:30:00.000Z",
  itemKind: "ticket",
  itemId: "t1",
  itemLabel: "T-1 Fix",
  depth: 0,
  outcome: "done",
  actions: [],
  note: "",
  ...extra,
});

describe("trigger events", () => {
  it("an upserted trigger is added or replaced; the others keep their identity", () => {
    const [a, b] = [trigger("a"), trigger("b")];
    const state = fromItems([a, b], (t) => t.id);
    const renamed = { ...a, name: "Renamed" };
    const next = applyTriggerEvent(state, { type: "triggers.upserted", trigger: renamed });
    expect(next.items.get("a")).toBe(renamed);
    expect(next.items.get("b")).toBe(b);
    expect(applyTriggerEvent(emptyState, { type: "triggers.upserted", trigger: a }).ids).toEqual([
      "a",
    ]);
  });

  it("a removed trigger goes; other events change nothing", () => {
    const state = fromItems([trigger("a")], (t) => t.id);
    expect(
      applyTriggerEvent(state, { type: "triggers.removed", id: "a", projectId: "p1" }).ids,
    ).toEqual([]);
    expect(applyTriggerEvent(state, { type: "sessions.upserted" })).toBe(state);
  });
});

describe("notice events", () => {
  it("a notice is added, a dismissed one leaves, and a deleted trigger takes its notices", () => {
    const [a, b, c] = [
      notice("n1", "t1", "2026-12-14T10:00:00Z"),
      notice("n2", "t1", "2026-12-14T10:05:00Z"),
      notice("n3", "t2", "2026-12-14T10:06:00Z"),
    ];
    let state = emptyState as ReturnType<typeof fromItems<Notice>>;
    for (const n of [a, b, c]) {
      state = applyNoticeEvent(state, { type: "triggers.notice", notice: n });
    }
    expect(state.ids).toEqual(["n1", "n2", "n3"]);
    const dismissed = applyNoticeEvent(state, {
      type: "triggers.notice",
      notice: { ...a, dismissed: true },
    });
    expect(dismissed.ids).toEqual(["n2", "n3"]);
    expect(dismissed.items.get("n3")).toBe(c);
    const deleted = applyNoticeEvent(state, {
      type: "triggers.removed",
      id: "t1",
      projectId: "p1",
    });
    expect(deleted.ids).toEqual(["n3"]);
    expect(applyNoticeEvent(state, { type: "triggers.removed", id: "zz", projectId: null })).toBe(
      state,
    );
  });
});

describe("cards", () => {
  const state = fromItems(
    [
      notice("n1", "t1", "2026-12-14T10:00:00Z"),
      notice("n2", "t2", "2026-12-14T10:01:00Z"),
      notice("n3", "t1", "2026-12-14T10:02:00Z"),
    ],
    (n) => n.id,
  );

  it("folds the notices of one trigger into one card, placed by its oldest notice", () => {
    expect(cardsOf(state)).toEqual([
      { id: "t1", since: "2026-12-14T10:00:00Z" },
      { id: "t2", since: "2026-12-14T10:01:00Z" },
    ]);
  });

  it("is the same array while nothing changed, and drops a card with its last notice", () => {
    const first = cardsOf(state);
    expect(cardsOf(state, first)).toBe(first);
    const more = applyNoticeEvent(state, {
      type: "triggers.notice",
      notice: notice("n4", "t2", "2026-12-14T10:09:00Z"),
    });
    expect(cardsOf(more, first)).toBe(first);
    const gone = applyNoticeEvent(state, {
      type: "triggers.notice",
      notice: { ...notice("n2", "t2", "2026-12-14T10:01:00Z"), dismissed: true },
    });
    expect(cardsOf(gone, first).map((c) => c.id)).toEqual(["t1"]);
  });

  it("lists one trigger's notices newest first", () => {
    expect(noticesOf(state, "t1").map((n) => n.id)).toEqual(["n3", "n1"]);
  });
});

describe("words", () => {
  it("names durations in the biggest whole unit", () => {
    expect(durationLabel(30)).toBe("30 min");
    expect(durationLabel(90)).toBe("90 min");
    expect(durationLabel(60)).toBe("1 hour");
    expect(durationLabel(240)).toBe("4 hours");
    expect(durationLabel(1440)).toBe("1 day");
    expect(durationLabel(10080)).toBe("7 days");
  });

  it("reads one condition on its own, with the catalogue's labels", () => {
    const labels = { "field.plan": "Plan" };
    expect(conditionText({ on: "category", is: "done" })).toBe("Ticket is done");
    expect(conditionText({ on: "state", not: "Open" })).toBe("Ticket isn't Open");
    expect(conditionText({ on: "field.plan", empty: true }, labels)).toBe("Ticket has no plan");
    expect(conditionText({ on: "field.plan", is: "pro" }, labels)).toBe("Ticket's plan is pro");
  });

  it("builds the sentence", () => {
    const t = trigger("a", {
      actions: [
        { id: "1", type: "stopSessions", includeWaiting: false },
        { id: "2", type: "notify", text: "x" },
      ],
    });
    expect(sentenceOf(t)).toBe(
      "When a ticket has been done for 30 min, stop its sessions and tell me.",
    );
    expect(sentenceOf(t, undefined, "billing-api")).toBe(
      "In billing-api: when a ticket has been done for 30 min, stop its sessions and tell me.",
    );
    const quick = sentenceOf({
      kind: "ticket",
      heldForMin: 0,
      conditions: [
        { on: "category", is: "done" },
        { on: "sessions", is: "error" },
        { on: "field.plan", empty: true },
        { on: "state", not: "Review" },
      ],
      actions: [
        { type: "notify" },
        { type: "reportToLead" },
        { type: "stopSessions", includeWaiting: true },
      ],
    });
    expect(quick).toBe(
      "As soon as a ticket is done and its sessions is error and has no plan and isn't Review, tell me, tell the lead and stop its sessions, even those waiting for me.",
    );
    const held = sentenceOf({
      kind: "ticket",
      heldForMin: 120,
      conditions: [
        { on: "field.plan", is: "pro" },
        { on: "field.plan", empty: false },
      ],
      actions: [{ type: "comment" }],
    });
    expect(held).toBe(
      "When a ticket's plan has been pro and has had a plan for 2 hours, comment on it.",
    );
    expect(sentenceOf({ kind: "ticket", heldForMin: 0, conditions: [], actions: [] })).toBe(
      "As soon as a ticket exists, do nothing.",
    );
  });

  it("makes a server's reason a sentence", () => {
    expect(asSentence("it looped")).toBe("It looped.");
    expect(asSentence("what changed.")).toBe("What changed.");
  });

  it("says a time near now", () => {
    const now = Date.parse("2026-12-14T12:00:00Z");
    expect(agoLabel("2026-12-14T11:55:00Z", now)).toBe("5 min ago");
    expect(agoLabel("2026-12-14T09:00:00Z", now)).toBe("3 h ago");
    expect(agoLabel("2026-12-12T12:00:00Z", now)).toBe("2 d ago");
    expect(agoLabel("2026-12-14T12:20:00Z", now)).toBe("in 20 min");
    expect(agoLabel("2026-12-14T12:00:00Z", now)).toBe("now");
  });
});

describe("the diff against the last approval", () => {
  const name = (id: string | null) => (id === null ? "All projects" : `project ${id}`);
  const ALL = ["name", "kind", "projectId", "allowYoursAll", "conditions", "heldForMin", "actions"];

  it("lists every shown part of a trigger never approved", () => {
    const rows = diffOf(null, trigger("a"), ALL, name);
    expect(rows.map((r) => r.part)).toEqual([
      "Name",
      "Scope",
      "In all projects",
      "Conditions",
      "Held for",
      "Actions",
    ]);
    expect(rows.every((r) => r.was === null)).toBe(true);
    expect(rows.find((r) => r.part === "Scope")!.now).toEqual(["project p1"]);
  });

  it("shows was and now for the parts get says changed", () => {
    const approved = {
      name: "Trigger a",
      conditions: [{ on: "category", is: "done" }],
      heldForMin: 30,
      actions: [{ type: "stopSessions", includeWaiting: false }],
    };
    expect(diffOf(approved, trigger("a"), [])).toEqual([]);
    const changed = trigger("a", {
      heldForMin: 120,
      conditions: [{ on: "category", is: "open" }],
      actions: [
        { id: "1", type: "stopSessions", includeWaiting: true },
        { id: "2", type: "comment", text: "Done" },
      ],
    });
    const rows = diffOf(approved, changed, ["conditions", "heldForMin", "actions"]);
    expect(rows[0]).toEqual({
      part: "Conditions",
      was: ["Ticket is done"],
      now: ["Ticket is open"],
    });
    expect(rows[1]).toEqual({ part: "Held for", was: ["30 min"], now: ["2 hours"] });
    expect(rows[2]!.now).toEqual([
      "Stop its sessions, even those waiting for me",
      "Comment on it: “Done”",
    ]);
  });
});

describe("runs", () => {
  it("puts the latest run in a list, once, and replaces a changed one", () => {
    const old = [run("r2"), run("r1")];
    expect(runsWith(old, null)).toBe(old);
    expect(runsWith(old, run("r2"))).toBe(old);
    expect(runsWith(old, run("r3")).map((r) => r.id)).toEqual(["r3", "r2", "r1"]);
    const replaced = runsWith(old, run("r2", { outcome: "failed" }));
    expect(replaced.map((r) => r.outcome)).toEqual(["failed", "done"]);
  });
});

describe("the draft", () => {
  const full = (): Draft => ({
    ...draftOf(trigger("a")),
    name: "Done cleanup",
    actions: [
      { ...draftAction("notify"), text: " Done " },
      { ...draftAction("stopSessions"), id: "x", includeWaiting: true },
    ],
  });

  it("round-trips a trigger and picks the unit", () => {
    expect(heldParts(0)).toEqual({ heldAmount: "0", heldUnit: "minutes" });
    expect(heldParts(90)).toEqual({ heldAmount: "90", heldUnit: "minutes" });
    expect(heldParts(240)).toEqual({ heldAmount: "4", heldUnit: "hours" });
    expect(heldParts(2880)).toEqual({ heldAmount: "2", heldUnit: "days" });
    const d = draftOf(trigger("a", { projectId: null }));
    expect(d).toMatchObject({ scope: ALL_PROJECTS, heldAmount: "30" });
  });

  it("makes the verbs' input, keeping action ids and trimming text", () => {
    const { input, error } = inputOf(full());
    expect(error).toBeUndefined();
    expect(input).toEqual({
      name: "Done cleanup",
      kind: "ticket",
      conditions: [{ on: "category", is: "done" }],
      heldForMin: 30,
      actions: [
        { type: "notify", text: "Done" },
        { id: "x", type: "stopSessions", includeWaiting: true },
      ],
      maxPerHour: 20,
    });
  });

  it("converts the unit to minutes", () => {
    const d = { ...full(), heldAmount: "2", heldUnit: "days" as const };
    expect(inputOf(d).input).toMatchObject({ heldForMin: 2880 });
  });

  it("says what is missing", () => {
    const d = full();
    expect(inputOf({ ...d, name: " " }).error).toMatch(/name/);
    expect(inputOf({ ...d, scope: "" }).error).toMatch(/project/);
    expect(inputOf({ ...d, conditions: [] }).error).toMatch(/condition/);
    expect(inputOf({ ...d, conditions: [{ on: "state", is: "" }] }).error).toMatch(/value/);
    expect(inputOf({ ...d, heldAmount: "1.5" }).error).toMatch(/whole/);
    expect(inputOf({ ...d, heldAmount: "31", heldUnit: "days" }).error).toMatch(/30 days/);
    expect(inputOf({ ...d, actions: [] }).error).toMatch(/action/);
    expect(inputOf({ ...d, actions: [{ ...draftAction("comment"), text: " " }] }).error).toMatch(
      /text/,
    );
    expect(inputOf({ ...d, maxPerHour: "21" }).error).toMatch(/1 to 20/);
  });

  it("fills a preset in, off and unscoped", () => {
    const d = draftOfPreset({
      name: "Stop",
      draft: {
        kind: "ticket",
        conditions: [{ on: "category", is: "done" }],
        heldForMin: 30,
        actions: [
          { type: "stopSessions", includeWaiting: false },
          { type: "notify", text: "hi" },
        ],
      },
    });
    expect(d).toMatchObject({ name: "Stop", scope: "", heldAmount: "30" });
    expect(d.actions.map((a) => a.type)).toEqual(["stopSessions", "notify"]);
  });

  it("marks the subjects and values a project no longer offers", () => {
    const subjects = [{ name: "category", values: ["open", "done"] }, { name: "plan" }];
    const stale = staleOf(
      [
        { on: "category", is: "closed" },
        { on: "gone", is: "x" },
        { on: "plan", empty: true },
      ],
      subjects,
    );
    expect([...stale].toSorted()).toEqual(["closed", "gone"]);
  });
});

describe("the page's items", () => {
  it("reads what newItem writes", () => {
    expect(readItem(undefined)).toEqual({ kind: "list" });
    expect(readItem(newItem())).toEqual({ kind: "new" });
    expect(readItem(newItem({ project: "p 1", preset: "done-stop-sessions" }))).toEqual({
      kind: "new",
      project: "p 1",
      preset: "done-stop-sessions",
    });
    expect(readItem("abc")).toEqual({ kind: "one", id: "abc" });
  });
});

describe("the job and move actions", () => {
  const base = (): Draft => ({ ...draftOf(trigger("a")), name: "Jobs", actions: [] });

  it("reads them as phrases, naming a looser mode and the state", () => {
    const t = {
      kind: "ticket",
      conditions: [],
      heldForMin: 0,
      actions: [
        { type: "startSession" as const, permissionMode: "default" as const },
        { type: "startSession" as const, permissionMode: "auto" as const },
        { type: "moveTicket" as const, state: "review" },
      ],
    };
    expect(sentenceOf(t)).toBe(
      "As soon as a ticket exists, start a session in default mode, start a session in auto mode and move it to review.",
    );
    expect(sentenceOf({ ...t, kind: "session", actions: t.actions.slice(2) })).toContain(
      "move its ticket to review",
    );
  });

  it("shows mode, model and binding in the diff, so a flipped option reads differently", () => {
    const job = { type: "startSession" as const, prompt: "Go", permissionMode: "default" as const };
    const lines = (a: object) =>
      diffOf({ actions: [job] }, { kind: "ticket", actions: [a as never] }, ["actions"])[0]!;
    const approved = lines(job).was;
    expect(approved).toEqual(["Start a session in default mode: “Go”"]);
    expect(lines({ ...job, bindTicket: true }).now).not.toEqual(approved);
    expect(lines({ ...job, bindTicket: true }).now[0]).toContain("as work on the ticket");
    // A room reads as one, with whose mode its members work in (T-97).
    expect(lines({ ...job, bindTicket: true, as: "room" }).now[0]).toContain(
      "Start a room on the ticket, its members in my start mode",
    );
    expect(lines({ ...job, model: "opus" }).now).not.toEqual(approved);
    expect(lines({ ...job, model: "opus" }).now[0]).toContain("with opus");
    expect(lines({ ...job, permissionMode: "plan" }).now[0]).toContain("plan mode");
  });

  it("warns about a bound ticket in a looser mode, and about agent-written placeholders", () => {
    const a = { ...draftAction("startSession"), prompt: "Go", permissionMode: "auto" as const };
    expect(actionWarnings({ ...a, bindTicket: false }, [])).toEqual([]);
    expect(actionWarnings({ ...a, bindTicket: true }, [])[0]).toMatch(/title, fields and comments/);
    expect(actionWarnings({ ...a, bindTicket: true, permissionMode: "plan" }, [])).toEqual([]);
  });

  it("binds the ticket by default only on a ticket, and builds the verbs' input", () => {
    expect(draftAction("startSession", "ticket").bindTicket).toBe(true);
    expect(draftAction("startSession", "session").bindTicket).toBe(false);
    const job = {
      ...draftAction("startSession"),
      prompt: " Review {ticket.key} ",
      permissionMode: "plan" as const,
      model: " opus ",
    };
    const move = { ...draftAction("moveTicket"), state: "review" };
    expect(inputOf({ ...base(), actions: [job, move] }).input?.actions).toEqual([
      {
        type: "startSession",
        prompt: "Review {ticket.key}",
        permissionMode: "plan",
        bindTicket: true,
        as: "session",
        model: "opus",
      },
      { type: "moveTicket", state: "review" },
    ]);
    expect(inputOf({ ...base(), actions: [draftAction("startSession")] }).error).toMatch(/prompt/);
    expect(inputOf({ ...base(), actions: [draftAction("moveTicket")] }).error).toMatch(/state/);
  });

  it("always says session or room for a job on the ticket (T-97)", () => {
    const asOf = (a: Draft["actions"][number]) =>
      inputOf({ ...base(), actions: [a] }).input?.actions[0]!.as;
    expect(asOf({ ...draftAction("startSession"), prompt: "Go" })).toBe("session");
    const stored = (over: object) =>
      draftOf(
        trigger("a", {
          actions: [
            {
              id: "a1",
              type: "startSession",
              prompt: "Go",
              permissionMode: "default",
              bindTicket: true,
              ...over,
            },
          ],
        }),
      ).actions[0]!;
    expect([stored({}), stored({ as: "room" })].map(asOf)).toEqual(["session", "room"]);
  });

  it("round-trips a stored job into the draft", () => {
    const stored = {
      id: "a1",
      type: "startSession" as const,
      prompt: "Go",
      permissionMode: "auto" as const,
      bindTicket: false,
    };
    const t = { ...trigger("a"), actions: [stored] } as unknown as Trigger;
    expect(draftOf(t).actions[0]).toMatchObject({
      id: "a1",
      prompt: "Go",
      permissionMode: "auto",
      model: "",
    });
  });
});

describe("the pull request and workspace kinds", () => {
  it("reads them as sentences, and the removal's options in the diff", () => {
    const t = {
      kind: "workspace",
      conditions: [{ on: "ready", is: "yes" }],
      heldForMin: 10,
      actions: [{ type: "removeWorkspace" as const, requireMerged: true, worktreeOnly: true }],
    };
    expect(sentenceOf(t, { ready: "Ready to remove" })).toBe(
      "When a workspace's ready to remove has been yes for 10 min, remove the workspace (only if merged, worktrees only).",
    );
    expect(
      sentenceOf({
        kind: "pull",
        conditions: [{ on: "checks", is: "failing" }],
        heldForMin: 0,
        actions: [{ type: "moveTicket" as const, state: "review" }],
      }),
    ).toBe("As soon as a pull request is failing, move its ticket to review.");
    const line = (a: object) =>
      diffOf(null, { kind: "workspace", actions: [a as never] }, ["actions"])[0]!.now[0];
    expect(line({ type: "removeWorkspace", requireMerged: false, worktreeOnly: true })).toBe(
      "Remove the workspace (merged or not, worktrees only)",
    );
    expect(line({ type: "removeWorkspace", requireMerged: true, worktreeOnly: false })).toContain(
      "custom ones too",
    );
  });

  it("builds removeWorkspace's input with both options on by default", () => {
    const base: Draft = {
      ...draftOf(trigger("a")),
      kind: "workspace",
      conditions: [{ on: "ready", is: "yes" }],
      actions: [draftAction("removeWorkspace")],
    };
    expect(inputOf(base).input?.actions).toEqual([
      { type: "removeWorkspace", requireMerged: true, worktreeOnly: true },
    ]);
  });
});

describe("the script action", () => {
  const pin = { command: "/opt/run.sh", args: ["--fast"], fingerprint: "abcdef0123456789" };
  it("reads as a sentence, and the diff shows its command and pin", () => {
    expect(
      sentenceOf({
        kind: "ticket",
        conditions: [{ on: "category", is: "done" }],
        heldForMin: 0,
        actions: [{ type: "script" as const, timeoutSec: 60 }],
      }),
    ).toBe("As soon as a ticket is done, run my script.");
    const line = (a: object) =>
      diffOf(null, { kind: "ticket", actions: [a as never] }, ["actions"])[0]!.now[0];
    expect(line({ type: "script", timeoutSec: 30, pin })).toBe(
      "Run my script (/opt/run.sh --fast, pin abcdef01, at most 30 s)",
    );
    expect(line({ type: "script", timeoutSec: 60, pin: null })).toBe(
      "Run my script (no command set, at most 60 s)",
    );
  });

  it("builds its input with a timeout of 1 to 600 seconds", () => {
    const base: Draft = {
      ...draftOf(trigger("a")),
      actions: [{ ...draftAction("script"), id: "a1" }],
    };
    expect(inputOf(base).input?.actions).toEqual([{ id: "a1", type: "script", timeoutSec: 60 }]);
    const bad = (timeoutSec: string) =>
      inputOf({ ...base, actions: [{ ...base.actions[0]!, timeoutSec }] }).error;
    expect(bad("601")).toMatch(/1 to 600/);
    expect(bad("0")).toMatch(/1 to 600/);
    expect(bad("x")).toMatch(/1 to 600/);
  });
});

describe("the all-projects opt-in", () => {
  it("is in the input only for all projects, and a part of the diff", () => {
    const base: Draft = { ...draftOf(trigger("a")), allowYoursAll: true };
    expect(inputOf({ ...base, scope: "all" }).input?.allowYoursAll).toBe(true);
    expect(inputOf({ ...base, scope: "p1" }).input).not.toHaveProperty("allowYoursAll");
    expect(diffOf({ allowYoursAll: false }, { allowYoursAll: true }, ["allowYoursAll"])).toEqual([
      {
        part: "In all projects",
        was: ["Not allowed"],
        now: ["My own actions may run in every project"],
      },
    ]);
  });
});
