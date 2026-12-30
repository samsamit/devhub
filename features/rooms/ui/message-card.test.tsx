// @vitest-environment happy-dom
// One message of a room's log: who → whom, delivery, folding (docs/specs/room-view.md 1–3).

import { cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vite-plus/test";
import type { Message } from "../contract.ts";
import { MessageCard } from "./MessageCard.tsx";
import { peopleOf } from "./people.ts";

afterEach(cleanup);

const who = peopleOf({
  members: [
    { name: "planner", role: "dev-hub:feature-planner", sessionId: "s1" },
    { name: "critic", role: "dev-hub:plan-critic", sessionId: "s2" },
    { name: "lead", role: "lead", sessionId: "s0" },
  ],
});

const message = (over: Partial<Message>): Message => ({
  id: "m1",
  roomId: "r1",
  seq: 3,
  from: "planner",
  to: "critic",
  text: "Short.",
  recipients: { critic: "delivered" },
  replyTo: null,
  createdAt: "2026-12-11T09:00:00Z",
  ...over,
});

function Card({ m }: { m: Message }) {
  const [open, setOpen] = useState(false);
  return <MessageCard message={m} who={who} expanded={open} onToggle={() => setOpen((o) => !o)} />;
}

it("names sender, role and recipient, and the delivery only when it didn't go through", () => {
  render(<Card m={message({ recipients: { critic: "not delivered" } })} />);
  const card = screen.getByRole("article", { name: "planner to critic" });
  expect(card.textContent).toContain("feature-planner");
  expect(card.textContent).toContain("#3");
  expect(card.textContent).toContain("not delivered");
  expect(card.className).toContain("ring-status-danger");
  cleanup();
  render(<Card m={message({})} />);
  expect(screen.getByRole("article").textContent).not.toContain("delivered");
  expect(screen.getByRole("article").className).not.toContain("ring-status-danger");
  // Short: nothing to fold.
  expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
});

it("shows the lead and the person in their own words, and all with its count", () => {
  render(
    <Card
      m={message({
        from: "lead",
        to: "all",
        recipients: { planner: "delivered", critic: "waiting" },
      })}
    />,
  );
  const card = screen.getByRole("article", { name: "lead to all" });
  expect(card.textContent).toContain("the room's lead");
  expect(card.textContent).toContain("all(2)");
  expect(card.textContent).toContain("critic· waiting");
  cleanup();
  render(
    <Card m={message({ from: "main-lead", to: "lead", recipients: { lead: "delivered" } })} />,
  );
  const main = screen.getByRole("article", { name: "main lead to lead" });
  expect(main.textContent).toContain("your main lead");
  cleanup();
  render(<Card m={message({ from: "critic", to: "user", recipients: {} })} />);
  expect(screen.getByRole("article", { name: "critic to You" })).toBeTruthy();
});

it("leads a folded message with a summary line buried in it", () => {
  const text = `Thanks.\n\n${"- a step\n".repeat(6)}## Verdict: not ready\n${"- more\n".repeat(10)}`;
  render(<Card m={message({ text })} />);
  expect(screen.getByText("Verdict: not ready", { selector: "p" })).toBeTruthy();
});

it("folds a long message behind its summary line and opens it on demand", () => {
  const text = `Thanks for the cases.\n\n${"- a step\n".repeat(20)}`;
  render(<Card m={message({ text })} />);
  const button = screen.getByRole("button", { name: "Show all (22 lines)" });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  button.click();
  return screen.findByRole("button", { name: "Show less" });
});

it("shows the person's images from the file route and their files by name and size (T-123)", () => {
  render(
    <Card
      m={message({
        from: "user",
        text: "",
        attachments: [
          { id: "f1", kind: "image", name: "shot.png", type: "image/png", size: 70 },
          {
            id: "f2",
            kind: "file",
            name: "notes.md",
            type: "application/octet-stream",
            size: 2048,
          },
        ],
      })}
    />,
  );
  expect(screen.getByRole("img", { name: "shot.png" }).getAttribute("src")).toBe("/api/files/f1");
  expect(screen.getByRole("group", { name: "Attached files" }).textContent).toBe("notes.md2.0 KB");
});
