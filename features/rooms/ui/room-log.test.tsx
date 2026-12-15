// @vitest-environment happy-dom
// Show everything, a room's whole log: threads or timeline, filters, marks, what's new
// (docs/specs/room-view.md 2, 5; room-one-chat.md 5.1).

import { createItemStore, fromItems } from "@dev-hub/core/client";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import type { Message, Room } from "../contract.ts";
import { withLayout } from "./log-test-dom.ts";
import { RoomLog } from "./RoomLog.tsx";

withLayout();
beforeEach(() => localStorage.clear());
afterEach(cleanup);

const room = {
  id: "r1",
  projectId: "p1",
  title: "Plan",
  goal: "g",
  status: "open",
  members: [
    { name: "planner", role: "dev-hub:feature-planner", sessionId: "s1" },
    { name: "critic", role: "dev-hub:plan-critic", sessionId: "s2" },
    { name: "lead", role: "lead", sessionId: "s0" },
  ],
} as unknown as Room;

const msg = (seq: number, from: string, to: string, text: string): Message => ({
  id: `m${seq}`,
  roomId: "r1",
  seq,
  from,
  to,
  text,
  recipients: to === "user" ? {} : { [to]: "delivered" },
  replyTo: null,
  createdAt: "2026-12-11T09:00:00Z",
});

const log = [
  msg(1, "planner", "critic", "Draft 1"),
  msg(2, "lead", "user", "Need you"),
  msg(3, "critic", "planner", "## Verdict: not ready\n\n**Blocker:** cycles"),
];
const storeOf = () => {
  const store = createItemStore<Message>({ apply: (s) => s });
  store.reset(fromItems(log, (m) => m.id));
  return store;
};
const open = (store = storeOf()) => render(<RoomLog store={store} room={room} onBack={() => {}} />);
const order = () => screen.getAllByRole("article").map((a) => a.getAttribute("aria-label"));

it("forgets a stored filter for a member the room no longer has", () => {
  localStorage.setItem("dev-hub.rooms.show.r1", "member:gone");
  open();
  expect(order()).toHaveLength(3);
  expect((screen.getByLabelText("Show") as HTMLSelectElement).value).toBe("everyone");
});

it("threads an answer under its message, newest thread last; the timeline keeps seq order", () => {
  open();
  expect(order()).toEqual(["lead to You", "planner to critic", "critic to planner"]);
  fireEvent.click(screen.getByRole("radio", { name: "Timeline" }));
  expect(order()).toEqual(["planner to critic", "lead to You", "critic to planner"]);
  // The choice is kept for the next view.
  expect(localStorage.getItem("dev-hub.rooms.layout")).toBe("timeline");
});

it("marks verdicts, blockers and messages for you", () => {
  open();
  const verdict = screen.getByRole("article", { name: "critic to planner" });
  const badges = within(verdict).getAllByText("Verdict: not ready");
  expect(badges.some((b) => b.getAttribute("data-slot") === "badge")).toBe(true);
  expect(within(verdict).getByText("Blocker")).toBeTruthy();
  expect(
    within(screen.getByRole("article", { name: "lead to You" })).getByText("For you"),
  ).toBeTruthy();
});

it("marks what came after the person last looked as new", () => {
  localStorage.setItem("dev-hub.rooms.seen.r1", "2");
  open();
  expect(
    within(screen.getByRole("article", { name: "critic to planner" })).getByText("New"),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("article", { name: "lead to You" })).queryByText("New"),
  ).toBeNull();
});

it("filters to one member's messages, and says when nothing matches", () => {
  open();
  fireEvent.change(screen.getByLabelText("Show"), { target: { value: "member:lead" } });
  expect(order()).toEqual(["lead to You"]);
  expect(screen.getByText("1 of 3")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Show"), { target: { value: "to:lead" } });
  expect(screen.queryAllByRole("article")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Show everyone's" }));
  expect(order()).toHaveLength(3);
});

it("remembers what the person saw at the end of the log", () => {
  open();
  expect(localStorage.getItem("dev-hub.rooms.seen.r1")).toBe("3");
  cleanup();
  // With a filter on, what it hides stays unseen.
  localStorage.setItem("dev-hub.rooms.seen.r1", "1");
  localStorage.setItem("dev-hub.rooms.show.r1", "member:lead");
  open();
  expect(localStorage.getItem("dev-hub.rooms.seen.r1")).toBe("1");
});

it("marks a delivery that failed with a badge, not only the chip's word", () => {
  const failed = { ...log[0]!, recipients: { critic: "not delivered" as const } };
  const store = createItemStore<Message>({ apply: (s) => s });
  store.reset(fromItems([failed], (m) => m.id));
  open(store);
  const card = screen.getByRole("article", { name: "planner to critic" });
  const marks = within(card).getAllByText("Not delivered");
  expect(marks.some((b) => b.getAttribute("data-slot") === "badge")).toBe(true);
});
