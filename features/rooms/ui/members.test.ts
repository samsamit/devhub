import { emptyState, type ItemState } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import type { Message } from "../contract.ts";
import { ago, applyActivity, progressOf, toolLine, type Activity } from "./members.ts";

const room = {
  members: [
    { name: "investigator", role: "r", sessionId: "s1" },
    { name: "planner", role: "r", sessionId: "s2" },
    { name: "critic", role: "r", sessionId: "s3" },
    { name: "lead", role: "lead", sessionId: "s0" },
  ],
};
let seq = 0;
const m = (from: string, to: string, recipients: Message["recipients"]) => ({
  seq: ++seq,
  from,
  to,
  recipients,
  createdAt: `2026-12-11T09:0${seq}:00Z`,
});

describe("progressOf", () => {
  it("counts a member's turns and keeps its last post", () => {
    seq = 0;
    const log = [
      m("lead", "investigator", { investigator: "delivered" }),
      m("investigator", "lead", { lead: "delivered" }),
      m("lead", "planner", { planner: "delivered" }),
      m("planner", "critic", { critic: "not delivered" }),
    ];
    const byName = Object.fromEntries(progressOf(room, log).map((p) => [p.name, p]));
    expect(byName.investigator).toMatchObject({ turns: 1, lastPost: { seq: 2 } });
    expect(byName.planner).toMatchObject({ turns: 1, lastPost: { to: "critic" } });
    // A delivery that failed is no turn.
    expect(byName.critic).toMatchObject({ turns: 0, lastPost: null });
    expect(byName.lead).toMatchObject({ turns: 1 });
  });
});

describe("toolLine", () => {
  it("says what a call does in a few words", () => {
    expect(toolLine("Read", { file_path: "/a/src/approvals/policy.ts" })).toBe("Read policy.ts");
    expect(toolLine("Bash", { command: "pnpm test", description: "Run the tests" })).toBe(
      "Bash Run the tests",
    );
    expect(toolLine("Grep", { pattern: "canApprove" })).toBe("Grep canApprove");
    expect(toolLine("mcp__devhub__rooms_post", { to: "critic", text: "x" })).toBe(
      "Posting to critic",
    );
    expect(toolLine("mcp__devhub__tickets_get", {})).toBe("tickets_get");
    expect(toolLine("Bash", { command: "x".repeat(200) }).length).toBe(80);
  });
});

describe("applyActivity", () => {
  it("keeps the latest tool or summary line of watched sessions only", () => {
    const apply = applyActivity((id) => id === "s1");
    const item = (sessionId: string, item: object) => ({ type: "sessions.item", sessionId, item });
    let state: ItemState<Activity> = emptyState;
    state = apply(state, item("s1", { kind: "tool", name: "Read", input: { file_path: "a.ts" } }));
    state = apply(state, item("s9", { kind: "tool", name: "Read", input: {} }));
    expect(state.items.get("s1")?.line).toBe("Read a.ts");
    expect(state.items.has("s9")).toBe(false);
    const same = apply(
      state,
      item("s1", { kind: "tool", name: "Read", input: { file_path: "a.ts" } }),
    );
    expect(same).toBe(state);
    state = apply(state, item("s1", { kind: "assistant", text: "hi" }));
    expect(state.items.get("s1")?.line).toBe("Read a.ts");
    state = apply(state, item("s1", { kind: "summary", text: "Read the approval code" }));
    expect(state.items.get("s1")?.line).toBe("Read the approval code");
  });
});

it("says how long ago", () => {
  const now = Date.parse("2026-12-11T10:00:00Z");
  expect(ago("2026-12-11T09:59:30Z", now)).toBe("just now");
  expect(ago("2026-12-11T09:57:00Z", now)).toBe("3 min ago");
  expect(ago("2026-12-11T07:00:00Z", now)).toBe("3 h ago");
  expect(ago("2026-12-09T10:00:00Z", now)).toBe("2 d ago");
});
