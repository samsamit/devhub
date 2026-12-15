// @vitest-environment happy-dom
// T-41 through the session view: the path every chat's question card takes. A
// session's chat, the lead's chat (LeadView hands its pane to this view:
// features/lead/ui/lead-session.test.tsx) and a room member's chat (MembersPanel
// opens this view) are all this view. Other is a choice with the same radio or
// checkbox as the options, chosen by focusing or typing in its box, and Submit
// sends the typed text through sessions.answer. The Needs you deck's path is in
// needs-you.render.test.tsx; the card's own rules in chat/interactions.test.tsx.

import { fromItems, layoutStore } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "../chat.ts";
import { stubLayout } from "./chat/test-dom.ts";
import { sessionsStore } from "./data.ts";
import { SessionView } from "./SessionView.tsx";

const hub = vi.hoisted(() => ({
  verbs: new Map<string, (input: unknown) => Promise<unknown>>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: (name: string, input: unknown) =>
      hub.verbs.get(name)?.(input) ?? Promise.reject(new Error(`no ${name}`)),
    listenToHub: () => () => {},
  };
});

// happy-dom does no layout: without it the virtualized transcript renders no rows.
let restoreLayout = () => {};
beforeEach(() => {
  restoreLayout = stubLayout();
});

afterEach(() => {
  cleanup();
  restoreLayout();
  hub.verbs.clear();
  layoutStore.closeView("center");
});

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  claudeSessionId: null,
  projectId: "p1",
  parentId: null,
  kind: "session",
  title: id,
  agentType: null,
  agentId: null,
  continuation: null,
  status: "waiting",
  model: null,
  effort: null,
  permissionMode: "default",
  groupId: null,
  context: null,
  createdAt: "2026-12-11T10:00:00.000Z",
  updatedAt: "2026-12-11T10:00:00.000Z",
  ...over,
});

const ask = (requestId: string, question: string, multiSelect: boolean): ChatItem => ({
  id: requestId,
  at: "2026-12-11T10:00:00.000Z",
  kind: "question",
  requestId,
  status: "pending",
  answers: null,
  questions: [
    {
      question,
      header: "Pick",
      multiSelect,
      options: [
        { label: "Alpha", description: "The first" },
        { label: "Beta", description: "The second" },
      ],
    },
  ],
});

/** The session view of a session asking one question; resolves once its card shows. */
async function open(multiSelect: boolean) {
  const s = session("s1");
  const answers: unknown[] = [];
  sessionsStore.reset(fromItems([s], (x) => x.id));
  hub.verbs.set("sessions.transcript", async () => ({
    session: s,
    items: [ask("r1", "Which one?", multiSelect)],
  }));
  hub.verbs.set("sessions.answer", async (input) => void answers.push(input));
  render(
    <TooltipProvider>
      <SessionView params={{ id: "s1" }} pane="center" />
    </TooltipProvider>,
  );
  const card = within(await screen.findByRole("group", { name: "Question from Claude" }));
  return { card, answers };
}

const checked = (el: HTMLElement) => (el as HTMLInputElement).checked;

describe("the question card in the session view", () => {
  it("single choice: Other has a radio, focusing its box chooses it, Submit sends the text", async () => {
    const { card, answers } = await open(false);
    const other = card.getByRole("radio", { name: /^Other/ });
    expect((other as HTMLInputElement).name).toBe(
      (card.getByRole("radio", { name: /Beta/ }) as HTMLInputElement).name,
    );
    fireEvent.click(card.getByRole("radio", { name: /Beta/ }));
    expect(checked(card.getByRole("radio", { name: /Beta/ }))).toBe(true);
    const box = card.getByRole("textbox", { name: "Other answer to: Which one?" });
    act(() => (box as HTMLInputElement).focus());
    expect(document.activeElement).toBe(box);
    expect(checked(other)).toBe(true);
    expect(checked(card.getByRole("radio", { name: /Beta/ }))).toBe(false);
    fireEvent.change(box, { target: { value: "Gamma" } });
    expect(card.getByRole("radio", { name: "Other Gamma" })).toBe(other);
    await act(async () => void fireEvent.click(card.getByRole("button", { name: "Submit" })));
    expect(answers).toEqual([
      { id: "s1", requestId: "r1", decision: "allow", answers: { "Which one?": "Gamma" } },
    ]);
  });

  it("multi choice: Other has a checkbox, typing ticks it and the other ticks stay", async () => {
    const { card, answers } = await open(true);
    fireEvent.click(card.getByRole("checkbox", { name: /Alpha/ }));
    const other = card.getByRole("checkbox", { name: /^Other/ });
    expect(checked(other)).toBe(false);
    const box = card.getByRole("textbox", { name: "Other answer to: Which one?" });
    act(() => (box as HTMLInputElement).focus());
    expect(document.activeElement).toBe(box);
    expect(checked(other)).toBe(true);
    expect(checked(card.getByRole("checkbox", { name: /Alpha/ }))).toBe(true);
    fireEvent.change(box, { target: { value: "Gamma" } });
    await act(async () => void fireEvent.click(card.getByRole("button", { name: "Submit" })));
    expect(answers).toEqual([
      {
        id: "s1",
        requestId: "r1",
        decision: "allow",
        answers: { "Which one?": "Alpha, Gamma" },
      },
    ]);
  });
});
