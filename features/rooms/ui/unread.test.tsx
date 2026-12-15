// @vitest-environment happy-dom
// Unread in rooms (T-56): a member's session finished unseen makes the room
// unread; the room's view, in a focused page, tells dev-hub its members are
// looked at, and stops saying so when it closes.

import { emptyState, fromItems, type ItemState } from "@dev-hub/core/client";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { Room } from "../contract.ts";
import { applySessionEvent, type MemberSession } from "./apply.ts";
import { unreadMembers, useMembersInView } from "./unread.ts";

const calls: { name: string; input: { window: string; ids: string[] } }[] = [];
vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: { window: string; ids: string[] }) => {
      calls.push({ name, input });
      return {};
    },
    listenToHub: () => () => {},
  };
});

afterEach(() => {
  cleanup();
  calls.length = 0;
  vi.restoreAllMocks();
});

const member = (name: string, sessionId: string | null) => ({
  name,
  role: `team:${name}`,
  sessionId,
  candidate: null,
});
const room: Room = {
  id: "r1",
  projectId: "p1",
  title: "Review",
  goal: "g",
  status: "open",
  proposedBy: "user",
  sincePerson: 0,
  lastForYou: null,
  members: [member("builder", "s1"), member("reviewer", "s2"), member("later", null)],
  createdAt: "t",
  updatedAt: "t",
} as Room;

const sessions = (...list: MemberSession[]) => fromItems(list, (s) => s.id).items;

describe("a room's unread members", () => {
  it("counts members whose turn ended unseen, not one waiting or failed", () => {
    expect(
      unreadMembers(
        room,
        sessions(
          { id: "s1", status: "idle", permissionMode: "default", unread: true },
          { id: "s2", status: "running", permissionMode: "default" },
        ),
      ),
    ).toBe(1);
    expect(
      unreadMembers(
        room,
        sessions(
          { id: "s1", status: "waiting", permissionMode: "default", unread: true },
          { id: "s2", status: "error", permissionMode: "default", unread: true },
        ),
      ),
    ).toBe(0);
    // Another room's session doesn't count.
    expect(
      unreadMembers(
        room,
        sessions({ id: "x", status: "idle", permissionMode: "default", unread: true }),
      ),
    ).toBe(0);
  });

  it("follows a member session's unread through sessions.upserted", () => {
    const empty = emptyState as ItemState<MemberSession>;
    const base = { id: "s1", status: "idle", permissionMode: "default", parentId: null };
    const read = applySessionEvent(empty, { type: "sessions.upserted", session: base });
    const unread = applySessionEvent(read, {
      type: "sessions.upserted",
      session: { ...base, unread: true },
    });
    expect(unread).not.toBe(read);
    expect(unread.items.get("s1")?.unread).toBe(true);
    const again = applySessionEvent(unread, {
      type: "sessions.upserted",
      session: { ...base, unread: false },
    });
    expect(again.items.get("s1")?.unread).toBeUndefined();
  });
});

function InView({ ids, unread = 0 }: { ids: string[]; unread?: number }) {
  useMembersInView(ids, "center", unread);
  return null;
}

describe("the room's view", () => {
  it("says its members are looked at while the page has focus, and stops when it closes", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { unmount } = render(<InView ids={["s1", "s2"]} />);
    expect(calls).toEqual([
      {
        name: "sessions.viewing",
        input: { window: expect.stringMatching(/:room:center$/), ids: ["s1", "s2"] },
      },
    ]);
    unmount();
    expect(calls.at(-1)).toMatchObject({ name: "sessions.viewing", input: { ids: [] } });
  });

  it("says it again when a member turns unread in view (dev-hub lost the report)", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { rerender } = render(<InView ids={["s1"]} />);
    rerender(<InView ids={["s1"]} unread={1} />);
    expect(calls.filter((c) => c.input.ids.length > 0)).toHaveLength(2);
  });

  it("stops saying so when the page goes away", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    render(<InView ids={["s1"]} />);
    window.dispatchEvent(new Event("pagehide"));
    expect(calls.at(-1)).toMatchObject({ input: { ids: [] } });
  });

  it("says nothing is looked at while the page hasn't focus", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    render(<InView ids={["s1"]} />);
    expect(calls[0]).toMatchObject({ input: { ids: [] } });
  });
});
