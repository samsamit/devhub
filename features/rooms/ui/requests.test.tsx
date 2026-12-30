// @vitest-environment happy-dom
// What waits for the person in a room (docs/specs/room-one-chat.md 5.4), on a
// stand-in for the feature that owns the requests, and the room's badge on sessions.

import {
  createItemStore,
  emptyState,
  fromItems,
  layoutStore,
  setRequests,
  type ItemRequests,
  type RequestEntry,
} from "@dev-hub/core/client";
import { Button, Input } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Message, Room } from "../contract.ts";
import { roomsStore, sessionParents } from "./data.ts";
import ui from "./index.tsx";
import { layout, withLayout } from "./log-test-dom.ts";
import { roomAsks } from "./requests.tsx";
import { RoomChat } from "./RoomChat.tsx";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  listenToHub: () => () => {},
}));

withLayout();
const ask = (key: string, minute: number, wants: RequestEntry["wants"] = "permission") => ({
  key,
  since: `2026-12-15T10:0${minute}:00Z`,
  wants,
});
let waiting: Record<string, RequestEntry[]>;
const listeners = new Set<() => void>();
const none: RequestEntry[] = [];
const source: ItemRequests = {
  on: "session",
  read: (id) => waiting[id] ?? none,
  subscribe: (listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  Request: ({ request, heading }) => (
    <div>
      {heading}
      <Input aria-label={`Answer ${request}`} />
      <Button onClick={() => answered(request)}>Allow {request}</Button>
    </div>
  ),
};
const now = (next: Record<string, RequestEntry[]>) =>
  act(() => {
    waiting = next;
    for (const listener of listeners) listener();
  });
const answered = (key: string) =>
  now(
    Object.fromEntries(
      Object.entries(waiting).map(([id, list]) => [id, list.filter((r) => r.key !== key)]),
    ),
  );

const room = {
  id: "r1",
  projectId: "p1",
  title: "Plan",
  goal: "g",
  status: "open",
  members: [
    { name: "lead", role: "lead", sessionId: "s0" },
    { name: "critic", role: "r", sessionId: "s1" },
    { name: "old", role: "r", sessionId: "s2", removedAt: "x" },
  ],
} as unknown as Room;
beforeEach(() => {
  localStorage.clear();
  callVerb.mockImplementation(() => new Promise(() => {}));
  waiting = {
    s0: [ask("question", 2, "answer")],
    s1: [ask("first", 1), ask("last", 3)],
  };
  setRequests(new Map([["session", source]]));
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  act(() => setRequests(new Map()));
  roomsStore.reset(emptyState);
  sessionParents.reset(emptyState);
  layoutStore.closeView("right");
  layoutStore.closeView("center");
});
const chat = (log: Message[] = []) => {
  const store = createItemStore<Message>({ apply: (s) => s });
  store.reset(fromItems(log, (m) => m.id));
  return { store, ...render(<RoomChat store={store} room={room} />) };
};

it("shows every live session's requests at the chat's end, oldest first, with who asks", () => {
  chat();
  const section = screen.getByRole("region", { name: "Waiting for you" });
  const groups = [...section.querySelectorAll("[data-ask]")];
  expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
    "critic needs a permission",
    "lead asks you",
    "critic needs a permission",
  ]);
  expect(groups[0]!.textContent).toContain("criticneeds a permission");
  expect(section.textContent).toContain("3 wait for you");
  expect(roomAsks({ ...room, status: "closed" }, source.read)).toEqual([]);
  // One who left asks here too: its session has no other place (T-96).
  waiting = { s2: [ask("late", 0)] };
  expect(roomAsks(room, source.read).map((a) => a.member)).toEqual(["old"]);
});

it("keeps what is typed in one while another is answered, and hands the focus on", async () => {
  chat();
  fireEvent.change(screen.getByLabelText("Answer question"), { target: { value: "half" } });
  const allow = (name: string) => {
    const button = screen.getByRole("button", { name });
    button.focus();
    fireEvent.click(button);
  };
  allow("Allow first");
  expect((screen.getByLabelText("Answer question") as HTMLInputElement).value).toBe("half");
  expect(document.activeElement!.getAttribute("aria-label")).toBe("lead asks you");
  allow("Allow question");
  allow("Allow last");
  expect(screen.queryByRole("region", { name: "Waiting for you" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("log"));
  // Answered elsewhere, with the person at something else: the focus stays.
  now({ s1: [ask("more", 4)] });
  now({ s1: [ask("more", 4), ask("other", 5)] });
  const left = screen.getByRole("button", { name: "Allow more" });
  left.focus();
  left.blur();
  await Promise.resolve();
  answered("more");
  expect(document.activeElement).toBe(document.body);
});

const log = () => screen.getByRole("log");
const lead = (seq: number): Message => ({
  id: `m${seq}`,
  roomId: "r1",
  seq,
  from: "lead",
  to: "user",
  text: `Part ${seq}`,
  recipients: {},
  replyTo: null,
  createdAt: "2026-12-15T09:00:00Z",
});
const talk = (n: number) => Array.from({ length: n }, (_, i) => lead(i + 1));

/** Where the first request stands on screen. */
const at = () => {
  const [rows, foot] = [...log().children] as [HTMLElement, HTMLElement];
  return parseFloat(rows.style.height) + (parseFloat(foot.style.paddingTop) || 0) - log().scrollTop;
};
/** Past the moment in which rows being measured may still move what just came. */
const later = () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 10_000);
};

it.each([
  ["a long log", 6, 300],
  ["a log shorter than its pane", 1, 900],
])("keeps a request where it is on screen in %s, whatever comes or goes", (_, n, pane) => {
  Object.assign(layout, { pane, row: 100 });
  waiting = { s1: [ask("first", 1)] };
  const { store } = chat(talk(n));
  const before = at();
  expect(before).toBeLessThan(pane);
  later();
  const say = (count: number) => act(() => store.reset(fromItems(talk(count), (m) => m.id)));
  say(n + 2);
  expect(at()).toBe(before);
  now({ s1: [ask("first", 1), ask("second", 2)] });
  expect(at()).toBe(before);
  // Less above it than before: the "at work" line going, say.
  say(Math.max(0, n - 3));
  expect(at()).toBe(before);
});

it("shows a short room whole as its rows are measured", () => {
  Object.assign(layout, { pane: 900, row: 150 });
  waiting = { s1: [ask("first", 1)] };
  chat(talk(2));
  expect(at()).toBe(474);
});

it("gives the log to a message the person picks or writes, though a request was on screen", () => {
  Object.assign(layout, { pane: 300, row: 100 });
  waiting = { s1: [ask("first", 1)] };
  const { store, rerender } = chat(talk(8));
  rerender(<RoomChat store={store} room={room} show={2} />);
  const picked = log().scrollTop;
  // Under the log's own 12px, the goal and the first message, 100px each.
  expect(picked).toBe(212);
  act(() => store.reset(fromItems(talk(9), (m) => m.id)));
  expect(log().scrollTop).toBe(picked);
  fireEvent.click(screen.getByRole("button", { name: "Needs you (1)" }));
  const rows = () => parseFloat((log().firstElementChild as HTMLElement).style.height);
  act(() =>
    store.reset(fromItems([...talk(9), { ...lead(10), from: "user", to: "lead" }], (m) => m.id)),
  );
  // Their own words show above the request.
  expect(rows() - log().scrollTop).toBeGreaterThanOrEqual(100);
});

it("says how many wait while the person reads further up, and brings the oldest to the top", () => {
  Object.assign(layout, { pane: 300, row: 100 });
  localStorage.setItem("dev-hub.rooms.seen.r1", "1");
  chat(talk(6));
  fireEvent.click(screen.getByRole("button", { name: "Needs you (3)" }));
  expect(document.activeElement!.getAttribute("aria-label")).toBe("critic needs a permission");
  expect(screen.queryByRole("button", { name: /^Needs you/ })).toBeNull();
});

it("lets the second click of a double click pass, not answer the next request", () => {
  chat();
  fireEvent.click(screen.getByRole("button", { name: "Allow first" }), { detail: 1 });
  fireEvent.click(screen.getByRole("button", { name: "Allow question" }), { detail: 2 });
  expect(screen.getByRole("button", { name: "Allow question" })).toBeTruthy();
  expect(screen.getAllByRole("status").map((s) => s.textContent)).toContain(
    "Answered. 2 wait for you.",
  );
});

it("names a session's room, also for a subagent's session, and opens it; quiet in the sidebar", async () => {
  callVerb.mockImplementation(async (name: string) => {
    if (name === "rooms.list") return { rooms: [room] };
    if (name === "rooms.settings") return { pauseAfter: 40 };
    if (name === "sessions.list") {
      return {
        sessions: [
          { id: "s1", parentId: null, status: "running", permissionMode: "default" },
          { id: "sub", parentId: "s1" },
          { id: "deeper", parentId: "sub" },
        ],
      };
    }
    throw new Error(`unexpected ${name}`);
  });
  const Badge = ui.badges!.find((b) => b.on === "session")!.Badge;
  const { container, rerender } = render(<Badge id="deeper" passive />);
  expect(container.textContent).toBe("");
  rerender(<Badge id="deeper" passive={false} />);
  // From a card of Needs you, with the session nowhere on screen: in the center.
  fireEvent.click(await screen.findByRole("button", { name: "Open room Plan" }));
  expect(layoutStore.getState().views.center).toEqual({ kind: "room", params: { id: "r1" } });
  act(() => layoutStore.openView({ kind: "session", params: { id: "deeper" } }, "center"));
  fireEvent.click(screen.getByRole("button", { name: "Open room Plan" }));
  expect(layoutStore.getState().views.right).toEqual({ kind: "room", params: { id: "r1" } });
  // One who left still names it: its session has no other place in the sidebar (T-96).
  rerender(<Badge id="s2" passive={false} />);
  expect(
    screen.getByRole("button", { name: "Open room Plan, which this session left" }),
  ).toBeTruthy();
});
