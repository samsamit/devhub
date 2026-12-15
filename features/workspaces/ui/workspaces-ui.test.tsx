// @vitest-environment happy-dom
// Workspaces in the browser: the setting form saves command lines as lists of
// words, the list shows each workspace with its state, and a ticket's page
// offers removing its workspace only once it is ready; on verbs faked here.

import type { HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { CheckedWorkspace, Setting } from "../contract.ts";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  setting: null as unknown,
  workspaces: [] as unknown[],
  checkouts: [] as unknown[],
  editor: "VS Code" as string | null,
  settings: [] as unknown[],
  fail: null as string | null,
  listeners: new Set<(e: HubEvent) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (hub.fail && name.startsWith("workspaces.open")) throw new Error(hub.fail);
      if (name === "workspaces.setting") return { setting: hub.setting };
      if (name === "workspaces.setSetting") return { setting: hub.setting };
      if (name === "workspaces.checkouts") return { checkouts: hub.checkouts };
      if (name === "workspaces.list") return { workspaces: hub.workspaces };
      if (name === "projects.list") return { projects: [{ id: "p1" }] };
      if (name === "workspaces.get") return { workspace: hub.workspaces[0] ?? null };
      if (name === "projects.editor") return { editor: hub.editor, command: hub.editor && ["x"] };
      return {};
    },
    openSettings: (...args: unknown[]) => void hub.settings.push(args),
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { ProjectWorkspaces } = await import("./ProjectWorkspaces.tsx");
const { TicketWorkspace, WorkspaceBranch } = await import("./TicketWorkspace.tsx");
const { editorName, holdOpening, remember, workspaceActions } = await import("./open.ts");
const { revealLabel } = await import("@dev-hub/core/client");
const { concerns, draftOf, openingDraft, PREFILL_MS, proposeEdit } = await import("./data.ts");

const SETTING: Setting = {
  kind: "none",
  worktree: { where: ".claude/worktrees/{key}", branch: "{key}-{slug}", base: null, setup: null },
  custom: null,
  stopped: null,
};

function workspace(over: Partial<CheckedWorkspace> = {}): CheckedWorkspace {
  return {
    id: "w1",
    projectId: "p1",
    ticketId: "t1",
    ticketKey: "T-1",
    kind: "worktree",
    path: "/work/repo/.claude/worktrees/T-1",
    branch: "t-1-export",
    base: "main",
    createdAt: "2026-12-03T10:00:00Z",
    status: "ok",
    message: null,
    changes: 0,
    commits: 1,
    merged: false,
    pull: null,
    mergeOk: false,
    ticket: { key: "T-1", title: "Export invoices", state: "doing", category: "open" },
    session: null,
    ready: false,
    ...over,
  };
}

beforeEach(() => {
  hub.calls = [];
  hub.setting = SETTING;
  hub.workspaces = [];
  hub.checkouts = [];
  hub.editor = "VS Code";
  hub.settings = [];
  hub.fail = null;
  remember("t1", null);
  editorName.set(undefined);
});
afterEach(cleanup);

it("saves a git worktree setting with the setup command as a list of words", async () => {
  render(<ProjectWorkspaces project="p1" />);
  fireEvent.click(await screen.findByRole("radio", { name: "Git worktree" }));
  fireEvent.change(screen.getByLabelText("Setup command"), {
    target: { value: "pnpm  install --frozen-lockfile" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(hub.calls.find((c) => c.name === "workspaces.setSetting")?.input).toEqual({
      projectId: "p1",
      kind: "worktree",
      worktree: {
        where: ".claude/worktrees/{key}",
        branch: "{key}-{slug}",
        base: null,
        setup: ["pnpm", "install", "--frozen-lockfile"],
      },
    }),
  );
  expect(await screen.findByText("No workspaces yet")).toBeTruthy();
});

it("opens prefilled once from a setting proposal's Edit; saving is the person's own change", async () => {
  proposeEdit("p1", {
    projectId: "p1",
    kind: "custom",
    custom: ["/usr/bin/my-workspace", "workspace"],
  });
  render(<ProjectWorkspaces project="p1" />);
  expect(await screen.findByDisplayValue("/usr/bin/my-workspace workspace")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(hub.calls.find((c) => c.name === "workspaces.setSetting")?.input).toMatchObject({
      projectId: "p1",
      kind: "custom",
      custom: ["/usr/bin/my-workspace", "workspace"],
    }),
  );
  // Once: opened again, the form shows the setting as it is.
  cleanup();
  render(<ProjectWorkspaces project="p1" />);
  expect(await screen.findByRole("radio", { name: "None" })).toBeTruthy();
  expect(screen.queryByDisplayValue("/usr/bin/my-workspace workspace")).toBeNull();
});

it("fills an open form from a proposal's Edit, says so, and Reset goes back", async () => {
  hub.setting = { ...SETTING, kind: "custom", custom: { command: "/bin/ws", args: [] } };
  render(<ProjectWorkspaces project="p1" />);
  await screen.findByDisplayValue("/bin/ws");
  act(() => proposeEdit("p1", { projectId: "p1", kind: "custom", custom: ["/bin/other", "-x"] }));
  expect(await screen.findByDisplayValue("/bin/other -x")).toBeTruthy();
  expect(screen.getByText(/Filled in from a setting proposal/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  expect(screen.getByDisplayValue("/bin/ws")).toBeTruthy();
  expect(screen.queryByText(/Filled in from a setting proposal/)).toBeNull();
});

it("drops a proposal's values that no form used in time", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    proposeEdit("p1", { projectId: "p1", kind: "custom", custom: ["/usr/bin/my-workspace"] });
    vi.setSystemTime(Date.now() + PREFILL_MS + 1);
    const saved = draftOf(SETTING);
    expect(openingDraft("p1", saved)).toBe(saved);
  } finally {
    vi.useRealTimers();
  }
});

it("doesn't prefill a command whose argument has a space: the form would split it", () => {
  proposeEdit("p1", { projectId: "p1", kind: "custom", custom: ["/bin/ws", "--name", "a b"] });
  const saved = draftOf(SETTING);
  expect(openingDraft("p1", saved)).toBe(saved);
});

it("says when a pinned command changed", async () => {
  hub.setting = {
    ...SETTING,
    kind: "custom",
    custom: { command: "/bin/ws", args: ["--json"] },
    stopped: "the custom command changed since you set it",
  };
  render(<ProjectWorkspaces project="p1" />);
  expect(await screen.findByText("Workspaces are stopped")).toBeTruthy();
  expect((screen.getByLabelText("Command") as HTMLInputElement).value).toBe("/bin/ws --json");
});

it("lists each workspace with its ticket, state and Remove", async () => {
  hub.workspaces = [
    workspace({ changes: 2 }),
    workspace({ id: "w2", ticketKey: "T-2", status: "missing", changes: null }),
  ];
  render(<ProjectWorkspaces project="p1" />);
  expect(await screen.findAllByText("Export invoices", { selector: "span" })).toHaveLength(2);
  expect(screen.getByText(/2 uncommitted/)).toBeTruthy();
  expect(screen.getByText("Checked out")).toBeTruthy();
  expect(screen.getByText("Missing")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2);
});

it("shows nothing on a ticket without a workspace", async () => {
  const { container } = render(<TicketWorkspace id="t1" passive={false} />);
  await waitFor(() => expect(hub.calls.some((c) => c.name === "workspaces.get")).toBe(true));
  expect(container.textContent).toBe("");
});

it("shows the branch in the ticket page's header, the folder on hover", async () => {
  hub.workspaces = [workspace()];
  render(<WorkspaceBranch id="t1" passive={false} />);
  const branch = await screen.findByText("t-1-export");
  expect(branch.closest("[title]")?.getAttribute("title")).toContain(
    "/work/repo/.claude/worktrees/T-1",
  );
});

it("offers opening a ticket's workspace from its menus, as the setting and its check read", async () => {
  const stop = holdOpening();
  const ticket = (path: string | null) => ({
    projectId: "p1",
    fields: { "workspaces.path": path },
  });
  const entries = () => workspaceActions("t1", ticket("/work/repo/.claude/worktrees/T-1"));
  const labels = () =>
    entries().map((a) => a.type === "item" && `${a.label}${a.disabled ? " (disabled)" : ""}`);
  const select = (i: number) => {
    const a = entries()[i];
    if (a?.type === "item") a.onSelect();
  };
  expect(workspaceActions("t1", ticket(null))).toEqual([]);
  await waitFor(() => expect(labels()[0]).toBe("Open workspace in VS Code"));
  expect(labels()[1]).toBe(revealLabel().replace("Show", "Show workspace"));
  select(0);
  await waitFor(() =>
    expect(hub.calls.at(-1)).toEqual({
      name: "workspaces.openInEditor",
      input: { projectId: "p1", ticketId: "t1" },
    }),
  );
  select(1);
  await waitFor(() =>
    expect(hub.calls.at(-1)).toEqual({
      name: "workspaces.reveal",
      input: { projectId: "p1", ticketId: "t1" },
    }),
  );

  // Found gone on the ticket's page: shown, not offered, until the workspace changes.
  hub.workspaces = [workspace({ status: "missing" })];
  render(<WorkspaceBranch id="t1" passive={false} />);
  expect(await screen.findByText("Can't open: its folder is gone")).toBeTruthy();
  expect(labels()).toEqual([
    "Open workspace in VS Code: its folder is gone (disabled)",
    `${revealLabel().replace("Show", "Show workspace")}: its folder is gone (disabled)`,
  ]);
  cleanup();
  for (const l of hub.listeners) l({ type: "workspaces.upserted", workspace: workspace() });
  expect(labels()[0]).toBe("Open workspace in VS Code");

  // No editor: the entry says so and opens Settings → Files.
  for (const l of hub.listeners) l({ type: "projects.editor", editor: null });
  expect(labels()[0]).toBe("Open workspace in an editor…");
  select(0);
  expect(hub.settings).toEqual([["projects.files"]]);
  stop();
});

it("opens the workspace from the ticket page's header, and says why it didn't", async () => {
  hub.workspaces = [workspace()];
  const stop = holdOpening();
  render(<WorkspaceBranch id="t1" passive={false} />);
  const button = await screen.findByRole("button", { name: "Open workspace in VS Code" });
  hub.fail = "T-1's workspace isn't a usable checkout";
  fireEvent.click(button);
  expect(await screen.findByText("The editor didn't open")).toBeTruthy();
  expect(screen.getByText("T-1's workspace isn't a usable checkout.")).toBeTruthy();
  expect(hub.calls.at(-1)).toEqual({
    name: "workspaces.openInEditor",
    input: { projectId: "p1", ticketId: "t1" },
  });
  stop();
});

it("shows the workspace in the Work tab, offers removing only once it is ready, and confirms first", async () => {
  hub.workspaces = [workspace({ changes: 2 })];
  render(<TicketWorkspace id="t1" passive={false} />);
  expect(await screen.findByText("2 uncommitted changes · 1 commit")).toBeTruthy();
  expect(screen.getByText("/work/repo/.claude/worktrees/T-1")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  hub.workspaces = [
    workspace({
      merged: true,
      ready: true,
      ticket: { key: "T-1", title: "Export invoices", state: "done", category: "done" },
    }),
  ];
  act(() => {
    for (const l of hub.listeners) l({ type: "tickets.upserted", ticket: { id: "t1" } } as never);
  });
  expect(await screen.findByText(/t-1-export is merged into main/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(hub.calls.find((c) => c.name === "workspaces.remove")?.input).toEqual({
      projectId: "p1",
      workspaceId: "w1",
    }),
  );
});

it("reloads on its own project's events only", () => {
  expect(
    concerns({ type: "workspaces.upserted", workspace: { projectId: "p1" } } as never, "p1"),
  ).toBe(true);
  expect(concerns({ type: "workspaces.removed", projectId: "p2" } as never, "p1")).toBe(false);
  expect(
    concerns({ type: "workspaces.checkoutUpserted", checkout: { projectId: "p1" } } as never, "p1"),
  ).toBe(true);
  expect(concerns({ type: "workspaces.checkoutRemoved", projectId: "p2" } as never, "p1")).toBe(
    false,
  );
  expect(concerns({ type: "sessions.upserted" } as never, "p1")).toBe(false);
});

it("lists the checkouts for review and removes one once confirmed", async () => {
  hub.checkouts = [
    {
      id: "c1",
      projectId: "p1",
      label: "#12 Fix the total",
      path: "/work/repo/.claude/worktrees/pr-12-1a2b3c4",
      commit: "1a2b3c4".padEnd(40, "0"),
      createdAt: "2026-12-15T10:00:00Z",
      status: "ok",
      changes: 2,
      session: { id: "s1", title: "PR #12" },
    },
  ];
  render(<ProjectWorkspaces project="p1" />);
  expect(await screen.findByText("1a2b3c4 · 2 uncommitted · read by PR #12")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove the checkout of #12 Fix the total" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(hub.calls.find((c) => c.name === "workspaces.removeCheckout")?.input).toEqual({
      projectId: "p1",
      checkoutId: "c1",
    }),
  );
});
