// @vitest-environment happy-dom
// The lead's page in Settings: the projects it sees, its wakes and its notes,
// each with its own loading and error state, all through the lead's verbs.

import { closeSettings, getSettings, layoutStore } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { pickOption } from "@dev-hub/core/ui/testing";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import ui from "./index.tsx";
import { ProjectLeadNotes } from "./LeadNotes.tsx";
import { LeadSettings } from "./LeadSettings.tsx";

const hub = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  verbs: new Map<string, (input: unknown) => Promise<unknown>>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: (name: string, input: unknown) => {
      hub.calls.push([name, input]);
      return hub.verbs.get(name)?.(input) ?? Promise.reject(new Error(`no ${name}`));
    },
    listenToHub: () => () => {},
  };
});

const wake = { on: true, paused: false, pauseAfter: 20, count: 0, held: 0 };

beforeEach(() => {
  hub.calls = [];
  hub.verbs.set("lead.visible", async () => ({
    projectIds: ["p1"],
    lead: { projectId: "lp", sessionId: "s1", status: "idle" },
  }));
  hub.verbs.set("projects.list", async () => ({
    projects: [
      { id: "p1", name: "alpha", path: "/w/alpha" },
      { id: "p2", name: "beta", path: "/w/beta" },
    ],
  }));
  hub.verbs.set("lead.wakeGuard", async () => wake);
  hub.verbs.set("lead.notes", async () => ({ text: "- ship it", at: null }));
});
afterEach(() => {
  cleanup();
  hub.verbs.clear();
  act(() => closeSettings());
});

const show = (item?: string) =>
  render(
    <TooltipProvider>
      <LeadSettings item={item} />
    </TooltipProvider>,
  );
const section = (name: string) => within(screen.getByRole("region", { name }));

it("registers one page for the lead, and commands that open it at a section", () => {
  expect(ui.settings?.map((p) => [p.id, p.title, p.group])).toEqual([["lead", "Lead", "Agents"]]);
  expect(ui.views?.map((v) => v.kind)).toEqual(["lead"]);
  const run = (id: string) =>
    ui.commands
      ?.find((c) => c.id === id)
      ?.run({ pane: "center", view: null, views: { center: null, right: null } });
  run("lead.notes");
  expect(getSettings()).toEqual({ open: true, page: "lead", item: "notes" });
  run("lead.projects");
  expect(getSettings()).toEqual({ open: true, page: "lead", item: "projects" });
});

it("ticks the projects the lead sees through lead.setVisible", async () => {
  hub.verbs.set("lead.setVisible", async () => ({}));
  show();
  const beta = await section("Projects it sees").findByRole("checkbox", { name: "beta" });
  expect(
    section("Projects it sees")
      .getByRole("checkbox", { name: "alpha" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  await act(async () => fireEvent.click(beta));
  expect(hub.calls).toContainEqual(["lead.setVisible", { projectIds: ["p1", "p2"] }]);
});

it("switches the wakes and sets when they pause, through the lead's verbs", async () => {
  hub.verbs.set("lead.setWake", async () => ({ ...wake, on: false }));
  hub.verbs.set("lead.setWakeGuard", async () => ({ ...wake, pauseAfter: 5 }));
  show();
  const on = await section("Wakes").findByRole("switch", { name: "Wake on its sessions' reports" });
  expect(on.getAttribute("aria-checked")).toBe("true");
  const pause = section("Wakes").getByLabelText("Pause wakes after");
  expect(pause.textContent).toBe("20 in a row without you");
  pickOption(pause, "5 in a row without you");
  await waitFor(() => expect(hub.calls).toContainEqual(["lead.setWakeGuard", { pauseAfter: 5 }]));
  await waitFor(() => expect(on.hasAttribute("disabled")).toBe(false));
  await act(async () => fireEvent.click(on));
  expect(hub.calls).toContainEqual(["lead.setWake", { on: false }]);
});

it("says why a wake change failed", async () => {
  hub.verbs.set("lead.setWake", async () => {
    throw new Error("the server is away");
  });
  show();
  const on = await section("Wakes").findByRole("switch");
  await act(async () => fireEvent.click(on));
  expect((await section("Wakes").findByRole("alert")).textContent).toMatch(/the server is away/i);
});

it("says so when the wakes didn't load, with a retry", async () => {
  hub.verbs.set("lead.wakeGuard", async () => {
    throw new Error("wakes are away");
  });
  show();
  expect(await section("Wakes").findByText("Couldn't load the wakes")).toBeTruthy();
  expect(section("Wakes").getByText(/wakes are away/i)).toBeTruthy();
  hub.verbs.set("lead.wakeGuard", async () => wake);
  fireEvent.click(section("Wakes").getByRole("button", { name: "Retry" }));
  expect(await section("Wakes").findByRole("switch")).toBeTruthy();
});

it("shows a pause of the wakes with Resume", async () => {
  hub.verbs.set("lead.wakeGuard", async () => ({ ...wake, paused: true, held: 3 }));
  hub.verbs.set("lead.resumeWakes", async () => wake);
  show();
  expect(
    await section("Wakes").findByText(/Wakes paused after 20 without you · 3 waiting/),
  ).toBeTruthy();
  await act(async () => fireEvent.click(section("Wakes").getByRole("button", { name: "Resume" })));
  expect(hub.calls).toContainEqual(["lead.resumeWakes", {}]);
});

it("edits the notes and saves them through lead.setNotes", async () => {
  hub.verbs.set("lead.setNotes", async (input) => ({
    ...(input as object),
    at: "2026-11-27T10:00:00Z",
  }));
  show();
  const notes = (await section("Notes").findByLabelText("General notes")) as HTMLTextAreaElement;
  expect(notes.value).toBe("- ship it");
  const save = section("Notes").getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(notes, { target: { value: "- ship it\n- then rest" } });
  await act(async () => fireEvent.click(save));
  expect(hub.calls).toContainEqual(["lead.setNotes", { text: "- ship it\n- then rest" }]);
});

it("says when the general notes changed and who changed them", async () => {
  hub.verbs.set("lead.notes", async () => ({
    text: "- ship it",
    at: "2026-11-27T10:00:00Z",
    by: "lead",
  }));
  show();
  await section("Notes").findByLabelText("General notes");
  expect(section("Notes").getByText(/^Changed .* by the lead$/)).toBeTruthy();
});

const showPart = (project: string) =>
  render(
    <TooltipProvider>
      <ProjectLeadNotes project={project} />
    </TooltipProvider>,
  );

it("adds a project's lead notes to its settings, saved through lead.setProjectNotes", async () => {
  expect(ui.projectSettings?.map((p) => [p.id, p.title, p.group])).toEqual([
    ["lead.projectNotes", "Lead notes", "Lead"],
  ]);
  hub.verbs.set("lead.projectNotes", async (input) => ({
    projectId: (input as { projectId: string }).projectId,
    text: "- PRs go to dev",
    at: "2026-11-27T10:00:00Z",
    by: "user",
  }));
  hub.verbs.set("lead.setProjectNotes", async (input) => ({
    ...(input as object),
    at: "2026-11-28T10:00:00Z",
    by: "user",
  }));
  showPart("p1");
  const notes = (await screen.findByLabelText("This project's notes")) as HTMLTextAreaElement;
  expect(hub.calls).toContainEqual(["lead.projectNotes", { projectId: "p1" }]);
  expect(notes.value).toBe("- PRs go to dev");
  expect(screen.getByText(/^Changed .* by you$/)).toBeTruthy();
  // The lead sees p1: no warning.
  await waitFor(() => expect(hub.calls.some(([name]) => name === "lead.visible")).toBe(true));
  expect(screen.queryByText("The lead doesn't see this project")).toBeNull();
  fireEvent.change(notes, { target: { value: "- PRs go to main" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
  expect(hub.calls).toContainEqual([
    "lead.setProjectNotes",
    { projectId: "p1", text: "- PRs go to main" },
  ]);
});

it("says when the lead doesn't see the project, with the way to tick it", async () => {
  hub.verbs.set("lead.projectNotes", async () => ({ text: "", at: null, by: null }));
  showPart("p2");
  expect(await screen.findByText("The lead doesn't see this project")).toBeTruthy();
  expect(screen.getByText("Never changed")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Choose the projects it sees" }));
  expect(getSettings()).toEqual({ open: true, page: "lead", item: "projects" });
});

it("keeps each section's error with a retry", async () => {
  hub.verbs.set("lead.notes", async () => {
    throw new Error("notes are away");
  });
  show();
  expect(await section("Notes").findByText(/notes are away/i)).toBeTruthy();
  hub.verbs.set("lead.notes", async () => ({ text: "back", at: null }));
  fireEvent.click(section("Notes").getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect((section("Notes").getByLabelText("General notes") as HTMLTextAreaElement).value).toBe(
      "back",
    ),
  );
  // The other sections loaded on their own.
  expect(section("Projects it sees").getByRole("checkbox", { name: "alpha" })).toBeTruthy();
});

it("opens the page on what the lead is made of beside the chat, and closes Settings", async () => {
  show();
  act(() => void 0);
  fireEvent.click(screen.getByRole("button", { name: "See its prompt and tools" }));
  expect(layoutStore.getState().views.right).toEqual({
    kind: "hub.agent",
    params: { agent: "lead" },
  });
  expect(getSettings().open).toBe(false);
  act(() => layoutStore.closeView("right"));
});
