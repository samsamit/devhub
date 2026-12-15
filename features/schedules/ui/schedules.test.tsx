// @vitest-environment happy-dom
// The Schedules page in Settings on faked verbs and hub events: what a row
// shows, creating through the form, a schedule's runs following its events
// (each linked to its session), and the warning on looser permission modes.

import { closeSettings, getSettings, openSettings, type HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { pickOption } from "@dev-hub/core/ui/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Run, Schedule } from "../contract.ts";

const hub = vi.hoisted(() => ({
  schedules: [] as unknown[],
  projects: [{ id: "p1", name: "storefront", path: "/w/storefront", hidden: false }],
  runs: [] as unknown[],
  calls: [] as [string, unknown][],
  opened: [] as unknown[],
  fail: new Map<string, string>(),
  listeners: new Set<(e: unknown) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    openView: (...args: unknown[]) => hub.opened.push(args),
    callVerb: async (name: string, input: unknown) => {
      hub.calls.push([name, input]);
      const failure = hub.fail.get(name);
      if (failure) throw new Error(failure);
      if (name === "schedules.list") return { schedules: hub.schedules };
      if (name === "projects.list") return { projects: hub.projects };
      if (name === "schedules.runs") return { runs: hub.runs };
      if (name === "schedules.create") {
        return { schedule: { ...schedule("new"), ...(input as object) } };
      }
      return { schedule: hub.schedules[0] };
    },
    listenToHub: (l: { onEvent: (e: unknown) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { SchedulesSettings } = await import("./SchedulesSettings.tsx");
const { default: ui } = await import("./index.tsx");
const { ScheduleDialogs } = await import("./parts.tsx");
const { loadState, schedulesStore } = await import("./data.ts");
const { proposeEdit } = await import("./apply.ts");

const MINUTE = 60_000;

function schedule(id: string, extra: Partial<Schedule> = {}): Schedule {
  return {
    id,
    projectId: "p1",
    name: `Schedule ${id}`,
    prompt: "Check the build",
    rule: { kind: "every", minutes: 30 },
    permissionMode: "default",
    on: true,
    nextAt: new Date(Date.now() + 20 * MINUTE).toISOString(),
    lastRun: null,
    createdAt: "2026-11-26T09:00:00.000Z",
    updatedAt: "2026-11-26T09:00:00.000Z",
    ...extra,
  };
}
const run = (id: number, extra: Partial<Run> = {}): Run => ({
  id,
  scheduleId: "a",
  at: new Date(Date.now() - 10 * MINUTE).toISOString(),
  outcome: "started",
  sessionId: `s${id}`,
  note: "",
  ...extra,
});
const emit = (event: HubEvent) =>
  act(() => {
    for (const listener of hub.listeners) listener(event);
    schedulesStore.flush();
  });

beforeEach(() => {
  hub.schedules = [];
  hub.runs = [];
  hub.calls = [];
  hub.opened = [];
  hub.fail.clear();
  loadState.set({ state: "loading" });
});
afterEach(() => {
  cleanup();
  act(() => closeSettings({ discard: true }));
});

describe("the Schedules page's list", () => {
  it("is one page in Settings, with no sidebar section or view", () => {
    expect(ui.settings?.map((p) => [p.id, p.title, p.group])).toEqual([
      ["schedules", "Schedules", "Work"],
    ]);
    expect(ui.sidebar).toBeUndefined();
    expect(ui.views).toBeUndefined();
    ui.commands
      ?.find((c) => c.id === "schedules.new")
      ?.run({ pane: "center", view: null, views: { center: null, right: null } });
    expect(getSettings()).toEqual({ open: true, page: "schedules", item: "new" });
  });

  it("lists each schedule with its project, its rule and when it is next due, or Off", async () => {
    hub.schedules = [schedule("a"), schedule("b", { on: false, nextAt: null })];
    render(<SchedulesSettings />);
    const a = await screen.findByRole("button", { name: /^Schedule a/ });
    expect(a.textContent).toMatch(/in (19|20) min/);
    expect(a.textContent).toContain("storefront · Every 30 minutes");
    expect(screen.getByRole("button", { name: /^Schedule b/ }).textContent).toContain("Off");
    fireEvent.click(a);
    expect(getSettings()).toEqual({ open: true, page: "schedules", item: "a" });
  });

  it("switches a schedule from its row, through schedules.setOn", async () => {
    hub.schedules = [schedule("a")];
    render(<SchedulesSettings />);
    const on = await screen.findByRole("switch", { name: "Schedule a: on" });
    expect(on.getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.click(on));
    expect(hub.calls.find(([name]) => name === "schedules.setOn")?.[1]).toEqual({
      projectId: "p1",
      scheduleId: "a",
      on: false,
    });
  });

  it("runs a schedule now from its row's menu, and says why when that is refused", async () => {
    hub.schedules = [schedule("a")];
    hub.fail.set("schedules.run", "not started: its previous run is still working");
    render(<SchedulesSettings />);
    const menu = await screen.findByRole("button", { name: "Actions for Schedule a" });
    fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Run now" }));
    expect((await screen.findByRole("alert")).textContent).toContain("still working");
  });

  it("says a schedule's last run failed, in words", async () => {
    hub.schedules = [schedule("a", { lastRun: run(1, { outcome: "failed", sessionId: null }) })];
    render(<SchedulesSettings />);
    const a = await screen.findByRole("button", { name: /^Schedule a/ });
    expect(a.textContent).toContain("Failed");
  });

  it("follows events: a new schedule shows, a removed one goes", async () => {
    render(<SchedulesSettings />);
    expect(await screen.findByText("No schedules yet")).toBeTruthy();
    emit({ type: "schedules.upserted", schedule: schedule("a") });
    expect(screen.getByRole("button", { name: /^Schedule a/ })).toBeTruthy();
    emit({ type: "schedules.removed", id: "a", projectId: "p1" });
    expect(screen.queryByRole("button", { name: /^Schedule a/ })).toBeNull();
  });

  it("offers a new schedule from the empty list", async () => {
    render(<SchedulesSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "New schedule" }));
    expect(getSettings()).toEqual({ open: true, page: "schedules", item: "new" });
  });

  it("says when schedules didn't load, with a retry", async () => {
    hub.fail.set("schedules.list", "the server is away");
    render(<SchedulesSettings />);
    expect(await screen.findByText("Couldn't load the schedules")).toBeTruthy();
    hub.fail.clear();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No schedules yet")).toBeTruthy();
  });
});

describe("one schedule on the page", () => {
  it("creates a schedule from the form and opens it", async () => {
    render(<SchedulesSettings item="new" />);
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Nightly" } });
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Run the checks" } });
    fireEvent.change(screen.getByLabelText("At"), { target: { value: "02:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Create schedule" }));
    await waitFor(() => expect(getSettings().item).toBe("new"));
    // The only project is chosen without asking.
    expect(hub.calls.find(([name]) => name === "schedules.create")?.[1]).toEqual({
      projectId: "p1",
      name: "Nightly",
      prompt: "Run the checks",
      rule: { kind: "daily", time: "02:30" },
      permissionMode: "default",
    });
    // The new schedule's own page (the fake gives it the id "new").
    expect(getSettings()).toEqual({ open: true, page: "schedules", item: "new" });
  });

  it("says what is missing before it calls anything", async () => {
    render(<SchedulesSettings item="new" />);
    fireEvent.click(await screen.findByRole("button", { name: "Create schedule" }));
    expect(screen.getByText("Give the schedule a name.")).toBeTruthy();
    expect(hub.calls.some(([name]) => name === "schedules.create")).toBe(false);
  });

  it("warns when the mode lets runs work unattended", async () => {
    render(<SchedulesSettings item="new" />);
    const mode = await screen.findByLabelText("Permission mode");
    expect(screen.queryByText("Runs work without you")).toBeNull();
    pickOption(mode, "Accept edits");
    expect(screen.getByText("Runs work without you")).toBeTruthy();
  });

  it("links a skipped run to the earlier run still at work", async () => {
    const skipped = run(2, {
      outcome: "skipped",
      sessionId: "s1",
      note: "its previous run is still running",
    });
    hub.schedules = [schedule("a", { lastRun: skipped })];
    hub.runs = [skipped, run(1, { sessionId: "s1" })];
    render(<SchedulesSettings item="a" />);
    expect(await screen.findByText("its previous run is still running")).toBeTruthy();
    act(() => openSettings("schedules", "a"));
    fireEvent.click(await screen.findByRole("button", { name: "Open the earlier run" }));
    expect(hub.opened).toEqual([[{ kind: "session", params: { id: "s1" } }, "center"]]);
  });

  it("shows a schedule's past runs, each started one linked to its session, and follows new runs", async () => {
    hub.schedules = [schedule("a", { lastRun: run(2) })];
    hub.runs = [run(2), run(1, { outcome: "skipped", sessionId: null, note: "still working" })];
    render(<SchedulesSettings item="a" />);
    expect(await screen.findByText("Skipped")).toBeTruthy();
    expect(screen.getByText("still working")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Open session" })).toHaveLength(1);
    // A run's link closes Settings and opens the session.
    act(() => openSettings("schedules", "a"));
    fireEvent.click(screen.getByRole("button", { name: "Open session" }));
    expect(hub.opened).toEqual([[{ kind: "session", params: { id: "s2" } }, "center"]]);
    expect(getSettings().open).toBe(false);
    // The timer ran it again: the event's lastRun joins the list.
    emit({ type: "schedules.upserted", schedule: schedule("a", { lastRun: run(3) }) });
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Open session" })).toHaveLength(2),
    );
  });

  it("loads the runs again when a held run gave way to the one that started", async () => {
    const held = run(1, { outcome: "waiting", sessionId: null });
    hub.schedules = [schedule("a", { lastRun: held })];
    hub.runs = [held];
    render(<SchedulesSettings item="a" />);
    expect(await screen.findByText("Waiting for the usage limit")).toBeTruthy();
    hub.runs = [run(2)];
    emit({ type: "schedules.upserted", schedule: schedule("a", { lastRun: run(2) }) });
    await waitFor(() => expect(screen.queryByText("Waiting for the usage limit")).toBeNull());
    expect(screen.getAllByRole("button", { name: "Open session" })).toHaveLength(1);
  });

  it("says so when the schedule changed under an edit, and follows it when untouched", async () => {
    hub.schedules = [schedule("a")];
    render(<SchedulesSettings item="a" />);
    const name = (await screen.findByLabelText("Name")) as HTMLInputElement;
    // Untouched, the form follows the change.
    emit({ type: "schedules.upserted", schedule: schedule("a", { name: "Renamed" }) });
    await waitFor(() => expect(name.value).toBe("Renamed"));
    expect(screen.queryByText("This schedule changed while you edited")).toBeNull();
    // With an edit under way it keeps the edit and says so.
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "My edit" } });
    emit({
      type: "schedules.upserted",
      schedule: schedule("a", { name: "Renamed", prompt: "An agent's prompt" }),
    });
    expect(await screen.findByText("This schedule changed while you edited")).toBeTruthy();
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("My edit");
    fireEvent.click(screen.getByRole("button", { name: "Load the newer version" }));
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe(
      "An agent's prompt",
    );
  });

  it("saves only when something changed, through schedules.update", async () => {
    hub.schedules = [schedule("a")];
    render(<SchedulesSettings item="a" />);
    const save = (await screen.findByRole("button", { name: "Save" })) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Check main" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(hub.calls.some(([name]) => name === "schedules.update")).toBe(true));
    expect(hub.calls.find(([name]) => name === "schedules.update")?.[1]).toEqual({
      projectId: "p1",
      scheduleId: "a",
      name: "Schedule a",
      prompt: "Check main",
      rule: { kind: "every", minutes: 30 },
      permissionMode: "default",
    });
  });

  it("fills an open form from a proposal's Edit, says so, and Reset goes back", async () => {
    hub.schedules = [schedule("a")];
    render(<SchedulesSettings item="a" />);
    await screen.findByRole("button", { name: "Save" });
    expect(screen.queryByText(/Filled in from a setting proposal/)).toBeNull();
    act(() => proposeEdit("a", { prompt: "From the agent" }));
    await waitFor(() =>
      expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("From the agent"),
    );
    expect(screen.getByText(/Filled in from a setting proposal/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("Check the build");
    expect(screen.queryByText(/Filled in from a setting proposal/)).toBeNull();
  });

  it("runs it now and shows why when that is refused", async () => {
    hub.schedules = [schedule("a")];
    hub.fail.set("schedules.run", "not started: its previous run is still working");
    render(<SchedulesSettings item="a" />);
    fireEvent.click(await screen.findByRole("button", { name: "Run now" }));
    expect((await screen.findByRole("alert")).textContent).toContain("still working");
    expect(hub.calls.find(([name]) => name === "schedules.run")?.[1]).toEqual({
      projectId: "p1",
      scheduleId: "a",
    });
  });

  it("deletes a schedule from its own page after a confirmation, and goes back to the list", async () => {
    hub.schedules = [schedule("a")];
    act(() => openSettings("schedules", "a"));
    render(
      <>
        <SchedulesSettings item="a" />
        <ScheduleDialogs />
      </>,
    );
    // An edit under way is no reason to ask: the schedule is gone.
    fireEvent.change(await screen.findByLabelText("Prompt"), { target: { value: "My edit" } });
    const menu = screen.getByRole("button", { name: "Schedule actions" });
    fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    expect(hub.calls.some(([name]) => name === "schedules.delete")).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "Delete schedule" }));
    await waitFor(() =>
      expect(getSettings()).toEqual({ open: true, page: "schedules", item: undefined }),
    );
    expect(hub.calls.find(([name]) => name === "schedules.delete")?.[1]).toEqual({
      projectId: "p1",
      scheduleId: "a",
    });
  });

  it("asks before an edit under way is left", async () => {
    hub.schedules = [schedule("a")];
    act(() => openSettings("schedules", "a"));
    render(<SchedulesSettings item="a" />);
    fireEvent.change(await screen.findByLabelText("Prompt"), { target: { value: "My edit" } });
    fireEvent.click(screen.getAllByRole("button", { name: "All schedules" })[0]!);
    // Still on the schedule: the shell holds the move until the user answers.
    expect(getSettings()).toEqual({ open: true, page: "schedules", item: "a" });
  });

  it("says so when the schedule is gone", async () => {
    render(<SchedulesSettings item="nope" />);
    expect(await screen.findByText("This schedule is gone")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "All schedules" })[0]!);
    expect(getSettings()).toEqual({ open: true, page: "schedules", item: undefined });
  });
});
