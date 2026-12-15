// @vitest-environment happy-dom
// The sidebar's Lead row (in the top area, no header): its status follows hub
// events, also those that arrive while lead.visible is still answering; it
// holds the chat and the wake's status line, the rest being in Settings; and
// the first-run view puts adding a folder first when there is no project at
// all.

import { closeSettings, getSettings, layoutStore } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useLeadSession } from "./data.ts";
import leadUi from "./index.tsx";
import { LeadRow } from "./LeadRow.tsx";
import { LeadView } from "./LeadView.tsx";

const hub = vi.hoisted(() => ({
  onEvent: undefined as ((event: unknown) => void) | undefined,
  verbs: new Map<string, (input: unknown) => Promise<unknown>>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: (name: string, input: unknown) =>
      hub.verbs.get(name)?.(input) ?? Promise.reject(new Error(`no ${name}`)),
    listenToHub: ({ onEvent }: { onEvent: (event: unknown) => void }) => {
      hub.onEvent = onEvent;
      return () => {};
    },
  };
});

afterEach(() => {
  cleanup();
  hub.verbs.clear();
});

const lead = (status: string) => ({
  projectIds: [],
  projects: [],
  lead: { projectId: "lp", sessionId: "s1", status },
});
const upserted = (status: string) => ({
  type: "sessions.upserted",
  session: { id: "s1", projectId: "lp", parentId: null, status },
});

it("keeps a status heard while lead.visible was answering over its older answer", async () => {
  let answer!: (value: unknown) => void;
  hub.verbs.set("lead.visible", () => new Promise((resolve) => (answer = resolve)));
  const { result } = renderHook(() => useLeadSession());
  act(() => hub.onEvent?.(upserted("waiting")));
  await act(async () => answer(lead("running")));
  expect(result.current).toMatchObject({ sessionId: "s1", status: "waiting" });
  act(() => hub.onEvent?.(upserted("idle")));
  expect(result.current?.status).toBe("idle");
});

it("offers adding a project folder first when there are no projects at all", async () => {
  hub.verbs.set("lead.visible", async () => ({ projectIds: [], projects: [], lead: null }));
  hub.verbs.set("projects.list", async () => ({ projects: [] }));
  render(<LeadView params={{}} pane="center" />);
  expect(await screen.findByRole("button", { name: "Add a project folder" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Choose projects" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Start the lead" })).toBeNull();
});

// Its chat is the sessions feature's session view, with that view's question cards
// (features/sessions/ui/question-paths.render.test.tsx): no chat of its own.
it("hands its chat to the session view of the lead's session, in its own pane", async () => {
  hub.verbs.set("lead.visible", async () => lead("waiting"));
  hub.verbs.set("projects.list", async () => ({ projects: [] }));
  render(<LeadView params={{}} pane="right" />);
  await vi.waitFor(() =>
    expect(layoutStore.getState().views.right).toEqual({ kind: "session", params: { id: "s1" } }),
  );
  layoutStore.closeView("right");
});

it("keeps only the chat in the sidebar: notes, projects and wakes are in Settings", async () => {
  hub.verbs.set("lead.visible", async () => lead("idle"));
  hub.verbs.set("lead.wakeGuard", async () => ({ on: true, paused: false, pauseAfter: 20 }));
  render(<LeadRow />);
  // Drawn as the sidebar's one row, so it lines up with the others (T-1).
  expect(screen.getByRole("button", { name: "Lead" }).dataset.slot).toBe("sidebar-button");
  for (const name of ["Notes", "Projects it sees", "Prompt and tools"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
  // The row's menu holds what belongs to the chat, and the way to the lead's settings.
  const menu = await screen.findByRole("button", { name: "Actions for the lead's chat" });
  await act(async () => {
    fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: "mouse" });
  });
  const items = (await screen.findAllByRole("menuitem")).map((i) => i.textContent);
  expect(items).toEqual(["New chat", "New chat, forget this one", "Lead settings…"]);
  await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Lead settings…" })));
  await vi.waitFor(() => expect(getSettings()).toMatchObject({ open: true, page: "lead" }));
  act(() => closeSettings());
});

it("is a row of the sidebar's top area, after the New button, not a section with a header", () => {
  expect(leadUi.sidebar ?? []).toEqual([]);
  expect(leadUi.sidebarTop).toMatchObject([{ id: "lead.chat", Row: LeadRow }]);
  expect(leadUi.sidebarTop![0]!.order).toBeGreaterThan(0);
});

it("says the chat's status beside its name, and nothing under it while the wakes are well", async () => {
  hub.verbs.set("lead.visible", async () => lead("waiting"));
  hub.verbs.set("lead.wakeGuard", async () => ({ on: true, paused: false, pauseAfter: 20 }));
  render(<LeadRow />);
  expect(await screen.findByText("Needs you")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Lead/ }).textContent).toBe("LeadNeeds you");
  expect(screen.queryByRole("status")).toBeNull();
});

it("keeps the wake's status line in the sidebar, with Resume", async () => {
  const calls: string[] = [];
  hub.verbs.set("lead.visible", async () => lead("idle"));
  hub.verbs.set("lead.wakeGuard", async () => ({
    on: true,
    paused: true,
    pauseAfter: 20,
    count: 20,
    held: 2,
  }));
  hub.verbs.set("lead.resumeWakes", async () => void calls.push("resume"));
  render(<LeadRow />);
  expect(await screen.findByText("Wakes paused after 20 without you · 2 waiting")).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Resume" })));
  expect(calls).toEqual(["resume"]);
});
