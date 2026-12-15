// The room as one chat (docs/specs/room-one-chat.md 5.2): the person's
// messages, the lead's and main lead's to them and a member's answer to them
// in full; every run of other traffic one crew line.

import { describe, expect, it } from "vite-plus/test";
import type { Message } from "../contract.ts";
import { chatRows, crewTitle, shownRows } from "./chat-rows.ts";

let seq = 0;
const m = (from: string, to: string, extra: Partial<Message> = {}): Message => ({
  id: `m${++seq}`,
  roomId: "r1",
  seq,
  from,
  to,
  text: "text",
  recipients: {},
  createdAt: "2026-12-15T10:00:00Z",
  ...extra,
});

describe("chatRows", () => {
  const added = { action: "added" as const, member: "x", role: "r", reason: null };
  it.each<[string, string, Partial<Message>, string]>([
    ["user", "lead", {}, "message"],
    ["lead", "user", {}, "message"],
    ["main-lead", "all", {}, "message"],
    ["critic", "user", {}, "message"],
    ["critic", "planner", {}, "crew"],
    ["lead", "critic", {}, "crew"],
    ["dev-hub", "lead", {}, "crew"],
    // An undelivered message between agents is the lead's; one to the lead shows.
    ["critic", "planner", { recipients: { planner: "not delivered" } }, "crew"],
    ["critic", "lead", { recipients: { lead: "not delivered" } }, "message"],
    // A crew change belongs to the run.
    ["lead", "user", { change: added }, "crew"],
  ])("%s to %s %j is a %s", (from, to, extra, kind) => {
    expect(chatRows([m(from, to, extra)]).map((r) => r.kind)).toEqual([kind]);
  });

  it("folds each run between full messages into one crew line, in time order", () => {
    seq = 0;
    const log = [
      m("user", "all"),
      m("lead", "investigator"),
      m("investigator", "lead"),
      m("user", "critic"),
      m("critic", "user", { replyTo: 4 }),
      m("planner", "critic", { text: "## Verdict: ready" }),
      m("critic", "planner", { text: "## Verdict: not ready" }),
      m("critic", "edge-cases", { recipients: { "edge-cases": "not delivered" } }),
      m("dev-hub", "lead"),
    ];
    const rows = chatRows(log);
    expect(
      rows.map((r) =>
        r.kind === "message" ? r.message.seq : `crew ${r.messages.map((x) => x.seq).join(",")}`,
      ),
    ).toEqual([1, "crew 2,3", 4, 5, "crew 6,7,8,9"]);
    expect(rows[4]).toMatchObject({
      kind: "crew",
      verdict: "not ready",
      failed: true,
    });
  });

  it("marks a member's message to the person as an answer only when it is one", () => {
    seq = 0;
    const rows = chatRows([
      m("user", "critic"),
      m("critic", "user", { replyTo: 1 }),
      m("planner", "user"),
    ]);
    expect(rows.map((r) => r.kind === "message" && r.answersYou)).toEqual([false, true, false]);
  });
});

describe("shownRows", () => {
  it("follows an opened crew line with its messages, also once the run grew", () => {
    seq = 0;
    const log = [m("user", "lead"), m("lead", "critic"), m("critic", "lead")];
    const read = (open: number[]) =>
      shownRows(chatRows(log), new Set(open)).map((r) =>
        r.kind === "crew" ? `crew ${r.open}` : `${r.kind} ${r.message.seq}`,
      );
    expect(read([])).toEqual(["message 1", "crew false"]);
    expect(read([2])).toEqual(["message 1", "crew true", "crewMessage 2", "crewMessage 3"]);
    expect(read([3])).toContain("crew true");
    log.push(m("lead", "planner"));
    expect(read([2])).toContain("crewMessage 4");
  });
});

describe("crewTitle", () => {
  const title = (...run: Message[]) => crewTitle(run, (name) => name);
  it("names who wrote, and how many messages", () => {
    seq = 0;
    expect(title(m("lead", "critic"), m("critic", "lead"), m("planner", "critic"))).toEqual({
      title: "lead, critic and planner",
      count: "3 messages",
    });
    expect(title(m("critic", "planner"))).toEqual({ title: "critic", count: "1 message" });
  });

  it("says a crew change in words, and doesn't count it as a message", () => {
    seq = 0;
    const change = (action: "added" | "removed", member: string) =>
      m("lead", "user", { change: { action, member, role: "r", reason: null } });
    expect(title(change("added", "critic"))).toEqual({ title: "lead added critic", count: null });
    expect(title(change("added", "critic"), change("removed", "planner"))).toEqual({
      title: "2 crew changes",
      count: null,
    });
    expect(title(change("added", "critic"), m("lead", "critic"))).toEqual({
      title: "lead",
      count: "1 message",
    });
  });
});
