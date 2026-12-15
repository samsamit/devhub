// @vitest-environment happy-dom
// The Claude settings view sums up what sessions in its project get, leads
// with permissions, lists the files highest first, and says so when the
// project is gone instead of a bare id.

import { TooltipProvider } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { SettingsView } from "./SettingsView.tsx";

const callVerb = vi.hoisted(() => vi.fn());
const closeView = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  closeView,
  listenToHub: () => () => {},
}));

const projects = { projects: [{ id: "p1", name: "api", path: "/work/api" }] };
const mode = {
  key: "permissions.defaultMode",
  kind: "value",
  value: "acceptEdits",
  from: { scope: "project", path: "/work/api/.claude/settings.json" },
  overrides: [],
  entries: [],
  description: "Default permission mode.",
};

afterEach(() => {
  cleanup();
  callVerb.mockReset();
  closeView.mockReset();
});

const open = (projectId: string) =>
  render(
    <TooltipProvider>
      <SettingsView params={{ projectId }} pane="right" />
    </TooltipProvider>,
  );

const model = {
  ...mode,
  key: "model",
  value: "claude-opus-5-5",
  from: { scope: "local", path: "/work/api/.claude/settings.local.json" },
  description: "Override the default model used by Claude Code.",
};
const files = ["user", "project", "local", "managed"].map((scope) => ({
  scope,
  path: `/${scope}/settings.json`,
  state: scope === "managed" ? "missing" : "read",
  problems: [],
}));

it("sums up the project's model and permission mode, and what the mode means", async () => {
  callVerb.mockImplementation(async (name: string) =>
    name === "projects.list" ? projects : { files: [], settings: [model, mode] },
  );
  open("p1");
  const summary = await screen.findByRole("region", { name: "Summary" });
  expect(summary.textContent).toMatch(/In api, sessions use claude-opus-5-5 \(local file\)\./);
  // dev-hub sessions take their composer's mode; defaultMode is the terminal's.
  expect(summary.textContent).toMatch(
    /permission mode is picked in its composer; claude in a terminal starts in Accept edits \(project file\)/,
  );
  expect(summary.textContent).toMatch(/the higher one wins: Managed, then Local/);
  // The row shows the mode by name, with Claude's value and key beside it.
  expect(screen.getByText("acceptEdits")).toBeTruthy();
  expect(screen.getByText("permissions.defaultMode")).toBeTruthy();
});

const allow = {
  ...mode,
  key: "permissions.allow",
  kind: "list",
  value: ["Bash(pnpm test *)"],
  from: null,
  entries: [{ scope: "project", path: "/p", value: "Bash(pnpm test *)", ignored: null }],
};
const deprecated = {
  ...mode,
  key: "includeCoAuthoredBy",
  value: false,
  description: "DEPRECATED. Use 'attribution' instead.",
};
const others = ["hooks.PostToolUse", "env.REGION", "enabledPlugins.tool@market"].map((key) => ({
  ...mode,
  key,
  value: key.startsWith("env.") ? "(set)" : true,
  description: null,
}));

it("finds rules by their text and settings by their plain name, and flags deprecated ones", async () => {
  callVerb.mockImplementation(async (name: string) =>
    name === "projects.list"
      ? projects
      : { files, settings: [model, mode, allow, deprecated, ...others] },
  );
  open("p1");
  await screen.findByRole("region", { name: "Summary" });
  const headings = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(headings()).toEqual([
    "Permissions",
    "Model and other settings",
    "Hooks",
    "MCP servers and plugins",
    "Environment variables",
    "Settings files",
  ]);
  expect(screen.getByText("Deprecated")).toBeTruthy();
  expect(screen.getByText("Use 'attribution' instead.")).toBeTruthy();

  const filter = screen.getByLabelText("Filter settings");
  fireEvent.change(filter, { target: { value: "pnpm test" } });
  expect(headings()).toEqual(["Permissions", "Settings files"]);
  expect(screen.getByText("Allow")).toBeTruthy();
  fireEvent.change(filter, { target: { value: "after a tool" } });
  expect(headings()).toEqual(["Hooks", "Settings files"]);
});

it("shows permissions before the model, and the files highest first", async () => {
  callVerb.mockImplementation(async (name: string) =>
    name === "projects.list" ? projects : { files, settings: [model, mode] },
  );
  open("p1");
  await screen.findByRole("region", { name: "Summary" });
  const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(headings).toEqual(["Permissions", "Model and other settings", "Settings files"]);
  const order = screen
    .getAllByRole("listitem")
    .map((li) => li.textContent ?? "")
    .filter((t) => t.includes("/settings.json"))
    .map((t) => t.match(/^(Managed|Local|Project|Personal)/)?.[1]);
  expect(order).toEqual(["Managed", "Local", "Project", "Personal"]);
  expect(screen.getByText("No file")).toBeTruthy();
});

it("says a removed project is gone and offers Close, not a Retry that can't help", async () => {
  callVerb.mockImplementation(async (name: string) => {
    if (name === "projects.list") return projects;
    throw new Error('there is no project with id "gone"');
  });
  open("gone");
  expect(await screen.findByText("This project is no longer in dev-hub")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(closeView).toHaveBeenCalledWith("right", { replace: true });
});
