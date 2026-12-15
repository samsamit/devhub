import { describe, expect, it } from "vite-plus/test";
import type { Message } from "../contract.ts";
import { marksOf, matches, parentsOf, threadRows } from "./thread.ts";

let seq = 0;
const m = (from: string, to: string, over: Partial<Message> = {}): Message => {
  seq++;
  return {
    id: `m${seq}`,
    roomId: "r",
    seq,
    from,
    to,
    text: "x",
    recipients: to === "user" ? {} : { [to]: "delivered" },
    replyTo: null,
    createdAt: "",
    ...over,
  };
};

describe("parentsOf", () => {
  it("takes replyTo when the sender named it", () => {
    seq = 0;
    const log = [m("lead", "planner"), m("critic", "lead"), m("planner", "lead", { replyTo: 1 })];
    expect(parentsOf(log)).toEqual(new Map([[3, 1]]));
  });

  it("else pairs a message with the recipient's latest unanswered one to the sender", () => {
    seq = 0;
    const log = [
      m("planner", "critic"), // 1
      m("critic", "planner"), // 2 answers 1
      m("planner", "critic"), // 3 answers 2
      m("critic", "planner"), // 4 answers 3
      m("critic", "planner"), // 5: 3 is answered already, nothing from planner since
    ];
    expect(parentsOf(log)).toEqual(
      new Map([
        [2, 1],
        [3, 2],
        [4, 3],
      ]),
    );
  });

  it("pairs an answer with a message to all, once", () => {
    seq = 0;
    const log = [m("user", "all"), m("planner", "user"), m("lead", "user")];
    expect(parentsOf(log)).toEqual(new Map([[2, 1]]));
  });

  it("ignores a replyTo that names no earlier message", () => {
    seq = 0;
    expect(parentsOf([m("a", "b", { replyTo: 7 })])).toEqual(new Map());
  });
});

describe("threadRows", () => {
  it("puts replies under their root, threads ordered by their latest message", () => {
    seq = 0;
    const log = [
      m("lead", "investigator"), // 1
      m("lead", "planner"), // 2
      m("investigator", "lead", { replyTo: 1 }), // 3
      m("planner", "critic"), // 4
      m("critic", "planner"), // 5 answers 4
    ];
    expect(threadRows(log, "threads").map((r) => [r.seq, r.depth])).toEqual([
      [2, 0],
      [1, 0],
      [3, 1],
      [4, 0],
      [5, 1],
    ]);
    expect(threadRows(log, "timeline").map((r) => [r.seq, r.depth])).toEqual([
      [1, 0],
      [2, 0],
      [3, 0],
      [4, 0],
      [5, 0],
    ]);
  });

  it("keeps a whole thread when one of its messages matches the filter", () => {
    seq = 0;
    const log = [m("planner", "critic"), m("critic", "planner"), m("lead", "investigator")];
    const toCritic = (x: Message) => matches(x, { kind: "member", name: "critic" });
    expect(threadRows(log, "threads", (x) => x.seq === 2).map((r) => r.seq)).toEqual([1, 2]);
    expect(threadRows(log, "timeline", toCritic).map((r) => r.seq)).toEqual([1, 2]);
  });
});

describe("matches", () => {
  it("filters by member and to lead", () => {
    seq = 0;
    const all = m("user", "all", { recipients: { lead: "delivered", planner: "delivered" } });
    const toLead = m("planner", "lead");
    expect(matches(all, { kind: "member", name: "planner" })).toBe(true);
    expect(matches(toLead, { kind: "member", name: "critic" })).toBe(false);
    expect(matches(toLead, { kind: "to", name: "lead" })).toBe(true);
    expect(matches(all, { kind: "to", name: "lead" })).toBe(true);
    expect(matches(toLead, { kind: "everyone" })).toBe(true);
  });
});

describe("marksOf", () => {
  it("reads verdicts from a Verdict line or a line of their own, not from prose", () => {
    seq = 0;
    expect(marksOf(m("c", "p", { text: "## Verdict: not ready\n\nThree findings" })).verdict).toBe(
      "not ready",
    );
    expect(marksOf(m("c", "p", { text: "**Verdict: ready**" })).verdict).toBe("ready");
    expect(marksOf(m("c", "p", { text: "Looks fine.\n\nLGTM" })).verdict).toBe("ready");
    expect(marksOf(m("c", "p", { text: "Changes requested" })).verdict).toBe("not ready");
    expect(marksOf(m("c", "p", { text: "The plan's ready for review." })).verdict).toBeNull();
  });

  it("reads negated, plural and next-line verdicts the way an agent writes them", () => {
    seq = 0;
    const verdict = (text: string) => marksOf(m("c", "p", { text })).verdict;
    expect(verdict("Verdict: not yet ready")).toBe("not ready");
    expect(verdict("Verdict: isn't ready")).toBe("not ready");
    expect(verdict("Verdict: needs changes")).toBe("not ready");
    expect(verdict("## Verdict\n\nReady to merge.")).toBe("ready");
    expect(verdict("LGTM, one nit below.\n\n- nit")).toBe("ready");
    expect(verdict("Approved with suggestions.")).toBe("ready");
    expect(verdict("Ready? Not sure what you mean.")).toBeNull();
  });

  it("finds blockers in the plural, not when the message says there are none", () => {
    seq = 0;
    const blocker = (text: string) => marksOf(m("c", "p", { text })).blocker;
    expect(blocker("Blockers: 1. cycles")).toBe(true);
    expect(blocker("This is blocked on the schema.")).toBe(true);
    expect(blocker("Not blocked on anything.")).toBe(false);
    expect(blocker("No blockers left.")).toBe(false);
    expect(blocker("**Blockers:** none")).toBe(false);
  });

  it("finds blockers outside code, messages for the person or the lead, failed deliveries", () => {
    seq = 0;
    expect(marksOf(m("e", "lead", { text: "**Blocker for the plan:** x" })).blocker).toBe(true);
    expect(marksOf(m("e", "lead", { text: "```\nblocked = 1\n```" })).blocker).toBe(false);
    expect(marksOf(m("e", "lead")).to).toBe("lead");
    expect(marksOf(m("e", "user")).to).toBe("user");
    expect(marksOf(m("e", "x")).to).toBeNull();
    expect(marksOf(m("e", "x", { recipients: { x: "not delivered" } })).failed).toBe(true);
  });
});
