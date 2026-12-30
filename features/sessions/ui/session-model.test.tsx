// @vitest-environment happy-dom
// A session's model and effort in another feature's view of it (T-103): what it
// runs on now, changed in place, and why when Claude Code refuses.

import { fromItems } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "../chat.ts";
import { sessionsStore, type Catalog } from "./data.ts";
import ui from "./index.tsx";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callVerb,
  listenToHub: () => () => {},
}));

const efforts: Catalog["models"][number]["efforts"] = ["low", "medium", "high"];
const row = (value: string, resolvedModel: string) => ({
  value,
  resolvedModel,
  displayName: value,
  description: value,
  efforts,
});
const catalog: Catalog = {
  commands: [],
  models: [row("sonnet", "claude-sonnet-5-5"), row("haiku", "claude-haiku-5-5")],
  defaults: { model: "claude-opus-5-5", effort: "high" },
};
const critic = {
  id: "s1",
  projectId: "p1",
  kind: "session",
  parentId: null,
  claudeSessionId: "c1",
  title: "critic",
  status: "running",
  model: "sonnet",
  effort: "medium",
} as unknown as SessionSummary;

let refuse = false;
let applied: Catalog["defaults"];
beforeEach(() => {
  refuse = false;
  // Its effort was changed in its own chat with /effort.
  applied = { model: "claude-sonnet-5-5", effort: "high" };
  callVerb.mockImplementation(async (name: string, input: Record<string, unknown>) => {
    if (name === "sessions.commands") return catalog;
    if (name === "sessions.applied") return { applied };
    if (name === "sessions.configure") {
      if (refuse) throw new Error("Claude Code refused the change");
      applied = { ...applied, model: "claude-haiku-5-5" };
      return { session: { ...critic, ...input } };
    }
    return new Promise(() => {});
  });
  sessionsStore.reset(fromItems([critic], (s) => s.id));
});
afterEach(cleanup);

const Control = ui.controls!.find((c) => c.on === "session")!.Control;
const show = () =>
  render(
    <TooltipProvider>
      <Control id="s1" whose="critic" />
    </TooltipProvider>,
  );
const pick = async (name: RegExp) => {
  fireEvent.pointerDown(await screen.findByRole("button", { name: /^critic's model and effort/ }), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  expect(await screen.findByText("Applies from the next turn")).toBeTruthy();
  fireEvent.click(await screen.findByRole("menuitemradio", { name }));
};

it("shows what the session runs on now, says whose it is, and changes that session", async () => {
  show();
  expect(await screen.findByText("Sonnet 5.5 · High")).toBeTruthy();
  await pick(/Haiku 5\.5/);
  expect(callVerb).toHaveBeenCalledWith("sessions.configure", { id: "s1", model: "haiku" });
  expect(await screen.findByText("Haiku 5.5 · High")).toBeTruthy();
});

it("keeps the last answer while the session starts or ends a turn, and asks again", async () => {
  show();
  await screen.findByText("Sonnet 5.5 · High");
  applied = { model: "claude-haiku-5-5", effort: "low" };
  act(() => sessionsStore.reset(fromItems([{ ...critic, status: "idle" }], (s) => s.id)));
  // Not "Medium", what it was set to.
  expect(screen.getByText("Sonnet 5.5 · High")).toBeTruthy();
  expect(await screen.findByText("Haiku 5.5 · Low")).toBeTruthy();
});

it("says why a change was refused, until the next one", async () => {
  refuse = true;
  show();
  await pick(/^Low$/);
  expect((await screen.findByRole("alert")).textContent).toContain("Claude Code refused");
  refuse = false;
  await pick(/^Low$/);
  await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("offers nothing for a subagent inside its parent: it has no model of its own to set", () => {
  sessionsStore.reset(
    fromItems([{ ...critic, kind: "subagent" as const, claudeSessionId: null }], (s) => s.id),
  );
  expect(show().container.textContent).toBe("");
});
