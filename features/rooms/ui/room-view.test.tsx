// @vitest-environment happy-dom
// The room view's states around its chat (docs/specs/room-one-chat.md 5.1, 5.3, 5.5).

import { fromItems, setRequests } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Message, Room } from "../contract.ts";
import type { MemberSession } from "./apply.ts";
import { memberSessions } from "./data.ts";
import { withLayout } from "./log-test-dom.ts";
import { RoomView } from "./RoomView.tsx";

const callVerb = vi.hoisted(() => vi.fn());
const hub = vi.hoisted(() => ({ opened: [] as unknown[][] }));
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callVerb,
  listenToHub: () => () => {},
  openView: (...args: unknown[]) => hub.opened.push(args),
}));

withLayout();
const room: Room = {
  id: "r1",
  projectId: "p1",
  title: "Plan",
  goal: "Plan approval delegation",
  status: "open",
  proposedBy: "user",
  sincePerson: 40,
  lastForYou: null,
  members: [
    { name: "lead", role: "lead", sessionId: "s0" },
    { name: "critic", role: "dev-hub:plan-critic", sessionId: "s1" },
  ],
  createdAt: "2026-12-15T09:00:00Z",
  updatedAt: "2026-12-15T09:00:00Z",
};
const message = (seq: number, from: string, to: string, text: string, extra = {}): Message => ({
  id: `m${seq}`,
  roomId: "r1",
  seq,
  from,
  to,
  text,
  recipients: {},
  replyTo: null,
  createdAt: "2026-12-15T09:00:00Z",
  ...extra,
});

let log: Message[];
let failing: boolean;
let limits: object;
beforeEach(() => {
  localStorage.clear();
  hub.opened.length = 0;
  log = [message(1, "lead", "user", "Started"), message(2, "lead", "critic", "Review it")];
  failing = false;
  limits = {};
});
afterEach(() => {
  cleanup();
  callVerb.mockReset();
});

async function show(over: Partial<Room> = {}, lead = "idle") {
  callVerb.mockImplementation(async (name: string) => {
    if (name === "rooms.list") return { rooms: [{ ...room, ...over }] };
    if (name === "rooms.settings") return { pauseAfter: 40 };
    if (name === "sessions.account") return { limits };
    if (name === "projects.list") return { projects: [] };
    if (name === "sessions.list") {
      return { sessions: [{ id: "s0", parentId: null, status: lead, permissionMode: "default" }] };
    }
    if (name === "rooms.messages") {
      if (failing) throw new Error("offline");
      return { messages: log };
    }
    return {};
  });
  render(
    <TooltipProvider>
      <RoomView params={{ id: "r1" }} pane="center" />
    </TooltipProvider>,
  );
  await screen.findByRole("button", { name: "Room actions" });
}

it("keeps a closed room's chat to read, with nothing to write in", async () => {
  await show({ status: "closed" });
  expect(await screen.findByRole("article", { name: "lead to You" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: /^Message/ })).toBeNull();
});

it("says when the messages didn't load, and tries again", async () => {
  failing = true;
  await show();
  expect((await screen.findByRole("alert")).textContent).toMatch(/offline/i);
  failing = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("log", { name: "Room chat" })).toBeTruthy();
});

it("shows everything said in the chat's place, and goes back to the chat with its focus", async () => {
  await show();
  await screen.findByRole("log", { name: "Room chat" });
  fireEvent.pointerDown(screen.getByRole("button", { name: "Room actions" }), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Show everything" }));
  expect(await screen.findByRole("article", { name: "lead to critic" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to the chat" }));
  expect(screen.queryByRole("article", { name: "lead to critic" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("log", { name: "Room chat" }));
});

it("brings a report picked in Results into the chat, its crew line opened", async () => {
  log.push(message(3, "critic", "lead", `## Review of the plan\n${"\nA finding.".repeat(14)}`));
  await show();
  const results = await screen.findByRole("button", { name: /^Results/ });
  const actions = screen.getByRole("button", { name: "Room actions" });
  fireEvent.pointerDown(actions, {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  // From Show everything too.
  fireEvent.click(await screen.findByRole("menuitem", { name: "Show everything" }));
  // The closing menu gives its button the focus, which would close a list opened before that.
  await waitFor(() => expect(document.activeElement).toBe(actions));
  fireEvent.click(results);
  fireEvent.click(await screen.findByRole("button", { name: /Review of the plan.*critic.*#3/ }));
  const opened = await screen.findByRole("button", { name: /critic to lead.*Review of the plan/ });
  expect(opened.getAttribute("aria-expanded")).toBe("true");
  expect(screen.queryByRole("dialog", { name: "Results" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(opened));
});

it("says why messages wait: the pause, with Resume, a stop, or Claude's limit", async () => {
  await show({ status: "paused" });
  expect(await screen.findByText(/Paused after 40 messages without you/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  await waitFor(() =>
    expect(callVerb).toHaveBeenCalledWith("rooms.resume", { projectId: "p1", roomId: "r1" }),
  );
  cleanup();
  await show({ status: "paused", stoppedAt: "2026-12-21T10:00:00Z" });
  expect(
    await screen.findByText("Stopped. Waiting messages were dropped; yours goes out first."),
  ).toBeTruthy();
  expect(screen.queryByText(/Paused after/)).toBeNull();
  cleanup();
  limits = { fiveHour: { status: "rejected", resetsAt: "2099-01-01T10:00:00Z" } };
  log.push(message(3, "user", "lead", "And?", { recipients: { lead: "waiting" } }));
  await show();
  expect(await screen.findByText(/Claude's usage limit: messages go out at/)).toBeTruthy();
});

it("says a request waits in the chat from Show everything, and names a session whose request isn't here", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await show({}, "waiting");
    expect(screen.queryByText(/needs you: answer in its session/)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    fireEvent.click(screen.getByRole("button", { name: "Open its session" }));
    expect(hub.opened).toEqual([[{ kind: "session", params: { id: "s0" } }, "right"]]);

    const asks = [{ key: "q", since: "", wants: "answer" as const }];
    act(() =>
      setRequests(
        new Map([
          [
            "session",
            {
              on: "session",
              read: (id) => (id === "s0" ? asks : []),
              subscribe: () => () => {},
              Request: () => null,
            },
          ],
        ]),
      ),
    );
    expect(screen.queryByText(/answer in its session/)).toBeNull();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Room actions" }), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show everything" }));
    const line = screen.getByText("A request waits for you in the chat").parentElement!;
    fireEvent.click(within(line).getByRole("button", { name: "Back to the chat" }));
    expect(screen.getByRole("log", { name: "Room chat" })).toBeTruthy();
  } finally {
    vi.useRealTimers();
    act(() => setRequests(new Map()));
  }
});

it("says when the lead's session failed, and opens it beside the room", async () => {
  await show({}, "error");
  fireEvent.click(await screen.findByRole("button", { name: "Open its session" }));
  expect(hub.opened).toEqual([[{ kind: "session", params: { id: "s0" } }, "right"]]);
  act(() =>
    memberSessions.reset(
      fromItems(
        [{ id: "s0", status: "idle", permissionMode: "default" } as MemberSession],
        (s) => s.id,
      ),
    ),
  );
  expect(screen.queryByText("The lead's session failed")).toBeNull();
});
