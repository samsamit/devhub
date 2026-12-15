import { describe, expect, it } from "vite-plus/test";
import { foldOf } from "./fold.ts";
import { initialsOf, peopleOf } from "./people.ts";

const room = {
  members: [
    { name: "investigator", role: "dev-hub:code-investigator", sessionId: "s1" },
    { name: "edge-cases", role: "dev-hub:edge-case-analyst", sessionId: "s2" },
    { name: "lead", role: "lead", sessionId: "s0" },
    { name: "planner", role: "dev-hub:planner", sessionId: "s3" },
    { name: "critic", role: "dev-hub:plan-critic", sessionId: "s4" },
    { name: "writer", role: "dev-hub:writer", sessionId: "s5" },
    { name: "tester", role: "dev-hub:tester", sessionId: "s6" },
  ],
};

describe("peopleOf", () => {
  it("gives each member a stable colour by its place, the lead left out, cycling after five", () => {
    const who = peopleOf(room);
    expect(
      ["investigator", "edge-cases", "planner", "critic", "writer", "tester"].map(
        (n) => who(n).tone,
      ),
    ).toEqual([0, 1, 2, 3, 4, 0]);
    // Same room, same colours.
    expect(peopleOf(room)("critic").tone).toBe(3);
  });

  it("gives the lead, the person and all their own look, never a member colour", () => {
    const who = peopleOf(room);
    expect(who("lead")).toMatchObject({ kind: "lead", label: "lead", tone: null });
    expect(who("user")).toMatchObject({ kind: "user", label: "You", tone: null });
    expect(who("all")).toMatchObject({ kind: "all", label: "all", tone: null });
    // A room without the lead still names it (a lead message in an old log).
    expect(peopleOf({ members: [] })("lead").kind).toBe("lead");
    // The person's main lead posting in the room has the lead's look, under its own label.
    expect(who("main-lead")).toMatchObject({ kind: "lead", label: "main lead", tone: null });
  });

  it("names the role when it says more than the name", () => {
    const who = peopleOf(room);
    expect(who("investigator").role).toBe("code-investigator");
    expect(who("planner").role).toBeNull();
    expect(who("gone")).toMatchObject({ label: "gone", tone: null, role: null });
  });

  it("makes initials from the name's parts", () => {
    expect(initialsOf("edge-cases")).toBe("EC");
    expect(initialsOf("reviewer-2")).toBe("R2");
    expect(initialsOf("planner")).toBe("PL");
  });
});

describe("foldOf", () => {
  it("leaves short messages open", () => {
    expect(foldOf("Ready. Ship it.")).toEqual({ folds: false, lines: 1, summary: null });
  });

  it("folds past 12 lines or 900 characters", () => {
    expect(foldOf("a\n".repeat(13)).folds).toBe(true);
    expect(foldOf("a".repeat(901)).folds).toBe(true);
    expect(foldOf("a\n".repeat(12)).folds).toBe(false);
  });

  it("leads with the summary line only when the message doesn't start with it", () => {
    const plan = `## The plan\n${"step\n".repeat(20)}`;
    expect(foldOf(plan).summary).toBeNull();
    const buried = `Thanks.\n\n${"x\n".repeat(5)}# Verdict: not ready\n${"y\n".repeat(10)}`;
    expect(foldOf(buried).summary).toBe("Verdict: not ready");
    // Lists, links and quotes at the top are the summary already.
    expect(foldOf(`- First point is this.\n${"x\n".repeat(20)}`).summary).toBeNull();
    expect(foldOf(`See [the plan](devhub:page/x) now.\n${"x\n".repeat(20)}`).summary).toBeNull();
  });
});
