// @vitest-environment happy-dom
// The room as one chat (docs/specs/room-one-chat.md 5.2, 5.5).

import { contextBlock, createItemStore, fromItems, type ItemStore } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import type { Message, Room } from "../contract.ts";
import type { MemberSession } from "./apply.ts";
import { memberActivity, memberSessions } from "./data.ts";
import { layout, withLayout } from "./log-test-dom.ts";
import { RoomChat } from "./RoomChat.tsx";

withLayout();
const sessions = (status: Record<string, string>) =>
  memberSessions.reset(
    fromItems(
      Object.entries(status).map(([id, s]) => ({ id, status: s }) as MemberSession),
      (s) => s.id,
    ),
  );
beforeEach(() => {
  localStorage.clear();
  sessions({ s0: "idle", s1: "idle", s2: "idle" });
  memberActivity.reset({ items: new Map(), ids: [] });
});
afterEach(cleanup);

const room = {
  id: "r1",
  projectId: "p1",
  title: "Plan",
  goal: "Plan approval delegation",
  status: "open",
  members: [
    { name: "lead", role: "lead", sessionId: "s0" },
    { name: "planner", role: "dev-hub:feature-planner", sessionId: "s1" },
    { name: "critic", role: "dev-hub:plan-critic", sessionId: "s2" },
  ],
} as unknown as Room;

const msg = (seq: number, from: string, to: string, text: string, extra = {}): Message => ({
  id: `m${seq}`,
  roomId: "r1",
  seq,
  from,
  to,
  text,
  recipients: to === "user" ? {} : { [to]: "delivered" },
  replyTo: null,
  createdAt: "2026-12-15T09:00:00Z",
  ...extra,
});
const chat = (log: Message[], of: Room = room) => {
  const store = createItemStore<Message>({ apply: (s) => s });
  store.reset(fromItems(log, (m) => m.id));
  return { store, ...render(<RoomChat store={store} room={of} />) };
};
const order = () => screen.queryAllByRole("article").map((a) => a.getAttribute("aria-label"));

it("shows the person's chat in full, and the crew's talk as lines that unfold", () => {
  chat([
    msg(1, "user", "lead", "Plan it"),
    msg(2, "lead", "planner", "Write the plan"),
    msg(3, "planner", "critic", "## Plan, draft 1\n\nThe table and the dates."),
    msg(4, "critic", "planner", "## Verdict: not ready\n\nCycles."),
    msg(5, "lead", "user", "The plan is ready"),
    msg(6, "user", "critic", "Why not draft 1?"),
    msg(7, "critic", "user", "It allowed cycles.", { replyTo: 6 }),
  ]);
  expect(order()).toEqual(["Goal", "You to lead", "lead to You", "You to critic", "critic to You"]);
  expect(screen.getByRole("article", { name: "You to critic" }).textContent).toContain("@critic");
  expect(screen.getByRole("article", { name: "You to lead" }).textContent).not.toContain("@");
  expect(screen.getByRole("article", { name: "critic to You" }).textContent).toContain(
    "answers you",
  );

  const crew = screen.getByRole("button", { name: /lead, planner and critic.*3 messages/ });
  expect(crew.textContent).toContain("Not ready");
  expect(crew.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(crew);
  // Each message one line, which opens to its whole text.
  const draft = screen.getByRole("button", { name: /planner to critic.*Plan, draft 1/ });
  expect(screen.queryByText("The table and the dates.")).toBeNull();
  fireEvent.click(draft);
  expect(screen.getByText("The table and the dates.")).toBeTruthy();
  fireEvent.click(crew);
  expect(screen.queryByRole("button", { name: /planner to critic/ })).toBeNull();
});

it("shows a long message to the person whole, and folds a long one between others", () => {
  const long = `The answer.\n\n${"- a step\n".repeat(20)}`;
  chat([
    msg(1, "lead", "user", long),
    msg(2, "critic", "user", long),
    msg(3, "main-lead", "lead", long),
  ]);
  const fold = (name: string) =>
    within(screen.getByRole("article", { name })).queryByRole("button", { name: /Show all/ });
  expect(fold("lead to You")).toBeNull();
  expect(fold("critic to You")).toBeNull();
  expect(fold("main lead to lead")).toBeTruthy();
});

it("says on the last line who works and at what, joined to the run it ends", () => {
  sessions({ s0: "idle", s1: "running", s2: "idle" });
  memberActivity.reset(
    fromItems([{ id: "s1", line: "Read policy.ts", at: "2026-12-15T09:00:00Z" }], (a) => a.id),
  );
  chat([msg(1, "user", "lead", "Plan it"), msg(2, "lead", "planner", "Write the plan")]);
  expect(
    screen.getByRole("button", { name: /Crew at work: planner · Read policy\.ts.*1 message/ }),
  ).toBeTruthy();
  act(() => sessions({ s0: "running", s1: "idle", s2: "idle" }));
  expect(screen.getByRole("button", { name: /Lead at work.*1 message/ })).toBeTruthy();
  act(() => sessions({ s0: "idle", s1: "idle", s2: "idle" }));
  expect(screen.queryByText(/at work/)).toBeNull();
});

it("says it on a line of its own after the person's message", () => {
  sessions({ s0: "running" });
  chat([msg(1, "user", "lead", "Plan it")]);
  expect(screen.getByText(/Lead at work/)).toBeTruthy();
});

it("shows where the person's message stands until it arrives", () => {
  chat([
    msg(1, "user", "critic", "Wait for this", { recipients: { critic: "waiting" } }),
    msg(2, "user", "planner", "Lost", { recipients: { planner: "not delivered" } }),
    msg(3, "user", "lead", "Got it"),
    msg(4, "user", "all", "All of you"),
  ]);
  const said = (name: string) => screen.getByRole("article", { name }).textContent;
  expect(said("You to critic")).toContain("Waiting");
  expect(said("You to planner")).toContain("Not delivered");
  expect(said("You to lead")).not.toMatch(/Waiting|delivered/);
  expect(said("You to lead")).toContain("#3");
  expect(said("You to all")).toContain("@everyone");
});

it("says whom a message of attached context alone went to", () => {
  const block = contextBlock([
    { kind: "page", target: "pg1", params: {}, mode: "brief", title: "Plan", text: "x" },
  ]);
  chat([msg(1, "user", "critic", block)]);
  expect(screen.getByRole("article", { name: "You to critic" }).textContent).toContain("@critic");
});

it("opens an empty room on its goal, with the lead starting", () => {
  sessions({ s0: "running" });
  const { container } = chat([]);
  expect(screen.getByRole("article", { name: "Goal" }).textContent).toContain(
    "Plan approval delegation",
  );
  expect(container.textContent).toContain("The lead is starting");
  act(() => sessions({ s0: "idle" }));
  expect(container.textContent).not.toContain("The lead is starting");
  expect(container.textContent).toContain("No messages yet");
});

it("keeps what came after the person last looked marked new, and reads all at the end", () => {
  localStorage.setItem("dev-hub.rooms.seen.r1", "1");
  chat([
    msg(1, "lead", "user", "Started"),
    msg(2, "lead", "planner", "Go"),
    msg(3, "lead", "user", "Done"),
  ]);
  const [first, last] = screen.getAllByRole("article", { name: "lead to You" });
  expect(within(first!).queryByText("New")).toBeNull();
  expect(within(last!).getByText("New")).toBeTruthy();
  expect(localStorage.getItem("dev-hub.rooms.seen.r1")).toBe("3");
  cleanup();
  // On a first visit nothing is new: there is no last look to count from.
  localStorage.clear();
  chat([msg(1, "lead", "user", "Started")]);
  expect(screen.queryByText("New")).toBeNull();
});

it("opens on the first unread message for the person, leaving the rest unseen", () => {
  // Rows taller than the guess: by the guess alone these would fit the pane.
  Object.assign(layout, { pane: 650, row: 250 });
  localStorage.setItem("dev-hub.rooms.seen.r1", "1");
  chat([1, 2, 3, 4].map((seq) => msg(seq, "lead", "user", `Part ${seq}`)));
  expect(localStorage.getItem("dev-hub.rooms.seen.r1")).toBe("1");
  expect(screen.getByRole("button", { name: /Jump to latest/ })).toBeTruthy();
});

const many = () => [
  ...Array.from({ length: 6 }, (_, i) => msg(i + 1, "lead", "user", `Part ${i + 1}`)),
  ...Array.from({ length: 5 }, (_, i) => msg(i + 7, "lead", "critic", `Review ${i + 1}`)),
];
const addTo = (store: ItemStore<Message>, message: Message) =>
  act(() => {
    const now = store.getState();
    store.reset({
      items: new Map(now.items).set(message.id, message),
      ids: [...now.ids, message.id],
    });
  });

it("stays with a crew line opened at the end while messages arrive, until the person writes", () => {
  Object.assign(layout, { pane: 300, row: 100 });
  const { store } = chat(many());
  const log = screen.getByRole("log");
  const top = log.scrollTop;
  expect(top).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: /lead.*5 messages/ }));
  addTo(store, msg(12, "critic", "lead", "Done"));
  expect(log.scrollTop).toBe(top);
  expect(screen.getByRole("button", { name: /Jump to latest/ })).toBeTruthy();
  addTo(store, msg(13, "user", "lead", "And?"));
  expect(log.scrollTop).toBeGreaterThan(top);
  expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();
});

it("shows an answer taller than the pane from its start, unread until the person reaches its end", () => {
  Object.assign(layout, { pane: 300, row: 100, long: 900 });
  const { store } = chat(many());
  const log = screen.getByRole("log");
  const seen = () => localStorage.getItem("dev-hub.rooms.seen.r1");
  addTo(store, msg(12, "lead", "user", "A short one"));
  expect(seen()).toBe("12");
  expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();

  // A browser says the log scrolled; the rows at its end are then the ones drawn.
  fireEvent.scroll(log);
  addTo(store, msg(13, "lead", "user", "A long answer"));
  expect(seen()).toBe("12");
  fireEvent.click(screen.getByRole("button", { name: "Jump to latest (1 new)" }));
  expect(log.scrollTop).toBe(log.scrollHeight - log.clientHeight);
  expect(seen()).toBe("13");
});

it("says a member added or removed in the crew's line, with who and why under it", () => {
  const { container } = chat([
    msg(1, "lead", "user", "added", {
      change: { action: "added", member: "critic", role: "r", reason: "The plan needs a review." },
    }),
  ]);
  expect(order()).toEqual(["Goal"]);
  fireEvent.click(screen.getByRole("button", { name: /lead added critic/ }));
  expect(container.querySelector("[data-room-change='added']")!.textContent).toContain(
    "The plan needs a review.",
  );
});

it("shows the images the person attached on their own message (T-123)", () => {
  const image = { id: "f1", kind: "image", name: "shot.png", type: "image/png", size: 70 };
  chat([msg(1, "user", "lead", "", { attachments: [image] })]);
  expect(screen.getByRole("img", { name: "shot.png" }).getAttribute("src")).toBe("/api/files/f1");
});
