// Who is at work in a room, for the chat's last line (docs/specs/room-one-chat.md 5.2).

import { expect, it } from "vite-plus/test";
import type { Room } from "../contract.ts";
import type { MemberSession } from "./apply.ts";
import { atWork } from "./working.ts";

const room = {
  members: [
    { name: "lead", sessionId: "s0" },
    { name: "critic", sessionId: "s1" },
    { name: "planner", sessionId: "s2" },
    { name: "old", sessionId: "s3", removedAt: "2026-12-15T10:00:00Z" },
  ],
} as Room;
const sessions = (status: Record<string, string>) =>
  new Map(Object.entries(status).map(([id, s]) => [id, { id, status: s } as MemberSession]));
const did = (lines: Record<string, [line: string, at: string]>) =>
  new Map(Object.entries(lines).map(([id, [line, at]]) => [id, { id, line, at }]));

it("names the member whose work is the latest, and what it does", () => {
  const running = sessions({ s0: "running", s1: "running", s2: "starting", s3: "running" });
  expect(
    atWork(
      room,
      running,
      did({
        s0: ["Posting to critic", "2026-12-15T10:09:00Z"],
        s1: ["Read policy.ts", "2026-12-15T10:01:00Z"],
        s2: ["Bash pnpm test", "2026-12-15T10:02:00Z"],
        s3: ["Read old.ts", "2026-12-15T10:10:00Z"],
      }),
    ),
  ).toEqual({ name: "planner", line: "Bash pnpm test" });
  // Nothing heard of it yet: it still works.
  expect(atWork(room, running, new Map())).toEqual({ name: "critic", line: null });
});

it("is the lead only when no member works, and no one when all rest", () => {
  expect(atWork(room, sessions({ s0: "running", s1: "idle" }), new Map())).toEqual({
    name: "lead",
    line: null,
  });
  expect(
    atWork(room, sessions({ s0: "idle", s1: "waiting", s3: "running" }), new Map()),
  ).toBeNull();
});
