// @vitest-environment happy-dom
// A room's one-line sidebar row (docs/specs/room-one-chat.md 4): its state,
// the most urgent first (needs you > error > stopped > error > for you > working > paused >
// quiet), where only the lead's failure is an error and the room is unread
// when its lead's session is.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { Room } from "../contract.ts";
import type { MemberSession } from "./apply.ts";

const hub = vi.hoisted(() => ({ opened: [] as unknown[][] }));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    openView: (...args: unknown[]) => hub.opened.push(args),
    callVerb: async () => ({}),
    listenToHub: () => () => {},
  };
});

const { emptyState, fromItems } = await import("@dev-hub/core/client");
const { TooltipProvider } = await import("@dev-hub/core/ui");
const { default: ui } = await import("./index.tsx");
const { memberSessions, roomsStore } = await import("./data.ts");
const { roomState } = await import("./signal.ts");

afterEach(() => {
  cleanup();
  hub.opened.length = 0;
  act(() => memberSessions.reset(emptyState));
});

const member = (name: string, sessionId: string | null) => ({
  name,
  role: name === "lead" ? "lead" : `dev-hub:${name}`,
  sessionId,
  candidate: null,
});

const room: Room = {
  id: "r1",
  projectId: "p1",
  title: "ENG-67 build",
  goal: "",
  status: "open",
  proposedBy: "agent",
  sincePerson: 0,
  lastForYou: null,
  members: [member("builder", "s1"), member("security", "s2"), member("lead", "lead1")],
  createdAt: "2026-12-14T08:00:00Z",
  updatedAt: "2026-12-14T08:00:00Z",
};

const s = (id: string, status: string, unread = false): MemberSession => ({
  id,
  status,
  permissionMode: "default",
  ...(unread ? { unread } : {}),
});
const of = (...list: MemberSession[]) => fromItems(list, (x) => x.id).items;

describe("a room's state", () => {
  it("ranks needs you, the lead's error, stopped, for you, working, paused, then quiet", () => {
    const paused = { ...room, status: "paused" as const };
    const steps: [MemberSession[], string][] = [
      [[s("s2", "waiting"), s("lead1", "error", true), s("s1", "running")], "waiting"],
      [[s("lead1", "error", true), s("s1", "running")], "error"],
      [[s("lead1", "idle", true), s("s1", "running")], "forYou"],
      [[s("lead1", "idle"), s("s1", "running")], "working"],
      [[s("lead1", "idle"), s("s1", "idle")], "paused"],
    ];
    for (const [sessions, kind] of steps) {
      expect(roomState(paused, of(...sessions)).kind, kind).toBe(kind);
    }
    expect(roomState(room, of(s("lead1", "idle"))).kind).toBe("quiet");
    // A stop the person made comes after needs you and the lead's error.
    const stopped = { ...paused, stoppedAt: "2026-12-21T10:00:00Z" };
    expect(roomState(stopped, of(s("lead1", "error"))).kind).toBe("error");
    expect(roomState(stopped, of(s("lead1", "idle", true), s("s1", "running"))).kind).toBe(
      "stopped",
    );
  });

  it("says when the session of one who left waits or is unread, not its work or failure (T-96)", () => {
    const left = { ...member("builder", "s1"), removedAt: "2026-12-15T09:00:00Z" };
    const withLeft = { ...room, members: [left, member("lead", "lead1")] };
    const kind = (status: string, unread = false) =>
      roomState(withLeft, of(s("s1", status, unread), s("lead1", "idle"))).kind;
    expect(kind("waiting")).toBe("waiting");
    expect(kind("idle", true)).toBe("forYou");
    expect(kind("running")).toBe("quiet");
    expect(kind("error")).toBe("quiet");
  });

  it("leaves a member's failure and unread to the lead", () => {
    expect(roomState(room, of(s("s1", "error", true), s("lead1", "idle"))).kind).toBe("quiet");
  });

  it("reads lastForYou and members' errors only for a room with no lead of its own (before T-67)", () => {
    const old = { ...room, members: [member("builder", "s1")] };
    expect(roomState(old, of(s("s1", "idle")), true).kind).toBe("forYou");
    expect(roomState(old, of(s("s1", "error")), true).kind).toBe("error");
    expect(roomState(room, of(s("lead1", "idle")), true).kind).toBe("quiet");
  });

  it("keeps Proposed and Closed", () => {
    expect(roomState({ ...room, status: "proposed" }, of()).kind).toBe("proposed");
    expect(roomState({ ...room, status: "closed" }, of(s("s1", "waiting"))).kind).toBe("closed");
  });
});

describe("a room's sidebar row", () => {
  const Row = ui.sidebarTree!.rows!.find((r) => r.kind === "room")!.Row;

  function draw(sessions: MemberSession[], over: Partial<Room> = {}) {
    act(() => {
      roomsStore.reset(fromItems([{ ...room, ...over }], (r) => r.id));
      memberSessions.reset(fromItems(sessions, (x) => x.id));
    });
    render(
      <TooltipProvider>
        <Row id="r1" count={0}>
          {null}
        </Row>
      </TooltipProvider>,
    );
  }

  it("is one line: the state's label for screen readers, the title, the crew size", () => {
    draw([s("lead1", "idle", true)]);
    const button = screen.getByText("ENG-67 build").closest("button")!;
    expect(button.textContent).toContain("For you");
    expect(screen.getByLabelText("2 members").textContent).toBe("2");
    // No chevron: its members aren't rows.
    expect(screen.queryByRole("button", { name: /members of/ })).toBeNull();
  });

  it("opens the room alone, also while a session of it waits", () => {
    draw([s("s1", "running"), s("lead1", "waiting")]);
    expect(screen.getByText("Needs you")).toBeTruthy();
    fireEvent.click(screen.getByText("ENG-67 build").closest("button")!);
    expect(hub.opened).toEqual([[{ kind: "room", params: { id: "r1" } }, "center"]]);
  });
});
