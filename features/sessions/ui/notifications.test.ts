import { describe, expect, it } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "../chat.ts";
import {
  attentionOnLoad,
  baseTitle,
  countWaitingOnce,
  needText,
  noticeFor,
  noticeTitle,
  parseSettings,
  seen,
  titleWithCount,
  transition,
  type Attention,
} from "./notifications.ts";

const session = (status: SessionSummary["status"], over: Partial<SessionSummary> = {}) =>
  ({
    id: "s1",
    claudeSessionId: null,
    projectId: "p1",
    parentId: null,
    kind: "session",
    title: "Fix the bug",
    agentType: null,
    agentId: null,
    continuation: null,
    status,
    model: null,
    effort: null,
    permissionMode: "default",
    groupId: null,
    context: null,
    createdAt: "t",
    updatedAt: "t",
    ...over,
  }) as SessionSummary;
const sub = (status: SessionSummary["status"]) =>
  session(status, { id: "sub", parentId: "s1", kind: "subagent" } as Partial<SessionSummary>);

describe("noticeFor", () => {
  it("notices a session starting to wait, subsessions too", () => {
    expect(noticeFor(session("running"), session("waiting"))).toBe("waiting");
    expect(noticeFor(sub("running"), sub("waiting"))).toBe("waiting");
  });

  it("notices a top-level turn finishing or failing, not a subsession's", () => {
    const unseen = session("idle", { unread: true });
    expect(noticeFor(session("running"), unseen)).toBe("finished");
    expect(noticeFor(session("running"), session("error"))).toBe("error");
    expect(noticeFor(sub("running"), sub("idle"))).toBeNull();
    expect(noticeFor(sub("running"), sub("error"))).toBeNull();
  });

  it("leaves out a room member's failure, keeps its permission request (contact)", () => {
    const member = { contact: "permissions" as const };
    expect(noticeFor(session("running", member), session("error", member))).toBeNull();
    expect(noticeFor(session("running", member), session("waiting", member))).toBe("waiting");
    const lead = { contact: "asks" as const };
    expect(noticeFor(session("running", lead), session("error", lead))).toBe("error");
  });

  it("leaves out a turn finishing in a session the person doesn't follow, or saw (T-68)", () => {
    // The server's unread is false for both: a lead's helper, a schedule's run, one in view.
    expect(noticeFor(session("running"), session("idle", { unread: false }))).toBeNull();
    expect(noticeFor(session("running", { unread: false }), session("error"))).toBe("error");
  });

  it("ignores no-change updates, first sightings and other moves", () => {
    expect(noticeFor(session("waiting"), session("waiting"))).toBeNull();
    expect(noticeFor(undefined, session("waiting"))).toBeNull();
    expect(noticeFor(session("starting"), session("running"))).toBeNull();
    expect(noticeFor(session("waiting"), session("running"))).toBeNull();
    expect(noticeFor(session("stopped"), session("idle"))).toBeNull();
  });
});

describe("transition", () => {
  const none: Attention = new Map();
  const away = { finished: false, focused: false };

  it("notifies and counts a session that starts waiting", () => {
    const r = transition(none, session("running"), session("waiting"), away);
    expect(r.notice).toBe("waiting");
    expect([...r.attention]).toEqual([["s1", "waiting"]]);
  });

  it("never notifies for the focused session, but still counts it while it waits", () => {
    const r = transition(none, session("running"), session("waiting"), {
      finished: true,
      focused: true,
    });
    expect(r.notice).toBeNull();
    expect(r.attention.get("s1")).toBe("waiting");
    const done = transition(none, session("running"), session("idle"), {
      finished: true,
      focused: true,
    });
    expect(done.notice).toBeNull();
    expect(done.attention.size).toBe(0);
  });

  it("notifies a finished turn only when the setting asks for it", () => {
    const idle = session("idle", { unread: true });
    expect(transition(none, session("running"), idle, away).notice).toBeNull();
    const on = transition(none, session("running"), idle, { ...away, finished: true });
    expect(on.notice).toBe("finished");
    expect(on.attention.get("s1")).toBe("finished");
  });

  it("always notifies an error", () => {
    expect(transition(none, session("running"), session("error"), away).notice).toBe("error");
  });

  it("stops counting a session once it is answered or runs again", () => {
    const waiting: Attention = new Map([["s1", "waiting"]]);
    expect(transition(waiting, session("waiting"), session("running"), away).attention.size).toBe(
      0,
    );
    const finished: Attention = new Map([["s1", "finished"]]);
    expect(transition(finished, session("idle"), session("running"), away).attention.size).toBe(0);
  });

  it("notifies a subagent's request once, for the subsession, and counts it once", () => {
    const known = new Map<string, SessionSummary>([
      ["s1", session("running")],
      ["sub", sub("running")],
    ]);
    const change = (attention: Attention, next: SessionSummary) => {
      const prev = known.get(next.id);
      known.set(next.id, next);
      return transition(attention, prev, next, { ...away, sessions: known });
    };
    // The host sets the subsession waiting, then its root.
    const first = change(none, sub("waiting"));
    expect(first.notice).toBe("waiting");
    const second = change(first.attention, session("waiting"));
    expect(second.notice).toBeNull();
    expect([...second.attention]).toEqual([["sub", "waiting"]]);
    // Answered: both run again and nothing counts.
    const third = change(second.attention, sub("running"));
    expect(change(third.attention, session("running")).attention.size).toBe(0);
  });

  it("counts a root that still waits on its own once its subagent is answered", () => {
    const known = new Map<string, SessionSummary>([
      ["s1", session("waiting")],
      ["sub", sub("running")],
    ]);
    const before: Attention = new Map([["sub", "waiting"]]);
    const r = transition(before, sub("waiting"), sub("running"), { ...away, sessions: known });
    expect([...r.attention]).toEqual([["s1", "waiting"]]);
  });

  it("names a subsession's notice with its root's title", () => {
    const root = session("waiting", { title: "Refactor auth" });
    expect(noticeTitle({ ...sub("waiting"), title: "Explore" }, root)).toBe(
      "Explore (in Refactor auth)",
    );
    expect(noticeTitle(root, root)).toBe("Refactor auth");
  });

  it("keeps the attention's identity when nothing changes", () => {
    const r = transition(none, session("running"), session("running"), away);
    expect(r.attention).toBe(none);
    expect(r.notice).toBeNull();
  });
});

describe("seen", () => {
  it("clears finished and failed notices of the sessions looked at, not waiting ones", () => {
    const attention: Attention = new Map([
      ["a", "finished"],
      ["b", "waiting"],
      ["c", "error"],
    ]);
    expect([...seen(attention, ["a", "b"])]).toEqual([
      ["b", "waiting"],
      ["c", "error"],
    ]);
    expect(seen(attention, ["b", "x"])).toBe(attention);
  });
});

describe("attentionOnLoad", () => {
  it("counts waiting sessions and keeps earlier notices that still hold, without notifying", () => {
    const before: Attention = new Map([
      ["done", "finished"],
      ["again", "finished"],
      ["broke", "error"],
    ]);
    const after = attentionOnLoad(before, [
      session("waiting", { id: "w" }),
      session("idle", { id: "done" }),
      session("running", { id: "again" }),
      session("error", { id: "broke" }),
      session("idle", { id: "quiet" }),
    ]);
    expect([...after]).toEqual([
      ["w", "waiting"],
      ["done", "finished"],
      ["broke", "error"],
    ]);
  });
});

describe("attentionOnLoad with subagents", () => {
  it("counts a subagent's request once, not again for its root", () => {
    const after = attentionOnLoad(new Map(), [session("waiting"), sub("waiting")]);
    expect([...after]).toEqual([["sub", "waiting"]]);
  });
});

describe("a root with a request of its own beside its subagent's", () => {
  const sessions = [session("waiting"), sub("waiting")];
  const asking = new Set(["s1", "sub"]);

  it("counts both requests once the root's own is known", () => {
    expect([...attentionOnLoad(new Map(), sessions, asking).keys()].sort()).toEqual(["s1", "sub"]);
    expect([...attentionOnLoad(new Map(), sessions).keys()]).toEqual(["sub"]);
  });

  it("recounts when the requests change, keeping its identity when nothing does", () => {
    const one: Attention = new Map([["sub", "waiting"]]);
    const both = countWaitingOnce(one, sessions, asking);
    expect([...both.keys()].sort()).toEqual(["s1", "sub"]);
    expect(countWaitingOnce(both, sessions, asking)).toBe(both);
    expect([...countWaitingOnce(both, sessions, new Set(["sub"])).keys()]).toEqual(["sub"]);
  });
});

describe("needText", () => {
  const permission = (status: "pending" | "allowed"): ChatItem => ({
    id: "p",
    at: "t",
    kind: "permission",
    requestId: "r",
    toolName: "Bash",
    input: {},
    status,
  });

  it("says what a waiting session asks for", () => {
    expect(needText("waiting", [permission("pending")])).toBe("Asks to use Bash.");
    expect(needText("waiting", [permission("allowed")])).toMatch(/permission or a question/);
    const question: ChatItem = {
      id: "q",
      at: "t",
      kind: "question",
      requestId: "r",
      // A question's heading is its first line (T-114); the body stays on the card.
      questions: [
        { question: "Which file?\n\nTwo match.", header: "File", multiSelect: false, options: [] },
      ],
      status: "pending",
      answers: null,
    };
    expect(needText("waiting", [question])).toBe("Asks: Which file?");
    expect(needText("finished")).toBe("Finished its turn.");
  });
});

describe("the page title and settings", () => {
  it("adds and strips the count", () => {
    expect(titleWithCount("dev-hub", 2)).toBe("(2) dev-hub");
    expect(titleWithCount("dev-hub", 0)).toBe("dev-hub");
    expect(baseTitle("(12) dev-hub")).toBe("dev-hub");
  });

  it("reads saved settings, falling back to off", () => {
    expect(parseSettings('{"browser":true,"finished":true}')).toEqual({
      browser: true,
      finished: true,
    });
    expect(parseSettings("not json")).toEqual({ browser: false, finished: false });
    expect(parseSettings(null)).toEqual({ browser: false, finished: false });
  });
});
