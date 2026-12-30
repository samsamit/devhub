// @vitest-environment happy-dom
// The MCP servers list on faked verbs: user-wide it reads and shows each
// server's words (scope, status, target, error) without switches; in a project
// it switches a server and reconnects a failed one; Refresh asks again; the
// provider picker shows only with two config folders.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { McpServerRow } from "../mcp/rows.ts";
import type { ProviderSummary } from "../providers.ts";

const hub = vi.hoisted(() => ({
  providers: [] as unknown[],
  servers: [] as unknown[],
  calls: [] as [string, Record<string, unknown>][],
  fail: null as string | null,
  signInAvailable: true,
  authUrl: "http://127.0.0.1:9/acme-sign-in",
  hold: null as Promise<void> | null,
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: Record<string, unknown>) => {
      hub.calls.push([name, input]);
      if (name === "sessions.providers") {
        return { providers: hub.providers, autoSwitch: { on: false, threshold: 90, order: [] } };
      }
      const list = {
        checkedAt: new Date().toISOString(),
        servers: hub.servers,
        signInAvailable: hub.signInAvailable,
      };
      if (name === "sessions.mcpAdd" || name === "sessions.mcpRemove") {
        await hub.hold;
        if (hub.fail) throw new Error(hub.fail);
        return list;
      }
      if (name === "sessions.mcpSignIn") {
        return { flowId: "f1", authUrl: hub.authUrl, done: false };
      }
      if (name === "sessions.mcpSetEnabled") {
        await hub.hold;
        if (hub.fail) throw new Error(hub.fail);
        hub.servers = (hub.servers as McpServerRow[]).map((s) =>
          s.name === input.server ? { ...s, status: input.enabled ? "connected" : "disabled" } : s,
        );
        return { ...list, servers: hub.servers };
      }
      return list;
    },
    listenToHub: () => () => {},
  };
});

const { McpServersSettings, ProjectMcpServers } = await import("./McpServers.tsx");
const { mcpStore } = await import("./mcp-data.ts");

const row = (patch: Partial<McpServerRow>): McpServerRow => ({
  name: "acme",
  scope: "user",
  status: "connected",
  error: null,
  transport: "stdio",
  target: "acme-mcp",
  toolCount: 2,
  removable: "user",
  signIn: null,
  flow: null,
  ...patch,
});
const provider = (id: string, folder: string, def: boolean, directory: string | null = null) =>
  ({ id, name: id, folder, default: def, directory }) as unknown as ProviderSummary;

beforeEach(() => {
  hub.providers = [provider("own", "~/.claude", true)];
  hub.servers = [
    row({}),
    row({
      name: "remote",
      scope: "project",
      status: "failed",
      error: "connect refused",
      target: "https://mcp.example.com",
    }),
  ];
  mcpStore.reset({ items: new Map(), ids: [] });
  hub.calls = [];
  hub.fail = null;
  hub.signInAvailable = true;
  hub.authUrl = "http://127.0.0.1:9/acme-sign-in";
  hub.hold = null;
});
afterEach(cleanup);

it("lists the servers user-wide with words for scope and status, and no switches", async () => {
  render(<McpServersSettings />);
  const list = await screen.findByRole("list", { name: "MCP servers" });
  const acme = within(list).getByText("acme").closest("li")!;
  expect(within(acme).getByText("User")).toBeTruthy();
  expect(within(acme).getByText("Connected")).toBeTruthy();
  expect(within(acme).getByText("acme-mcp")).toBeTruthy();
  const remote = within(list).getByText("remote").closest("li")!;
  expect(within(remote).getByText("Failed")).toBeTruthy();
  expect(within(remote).getByText("connect refused")).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Provider" })).toBeNull();
  expect(hub.calls.find(([n]) => n === "sessions.mcpServers")?.[1]).toEqual({ providerId: "own" });
});

it("switches a server for the project and reconnects a failed one", async () => {
  render(<ProjectMcpServers project="p1" />);
  const acme = await screen.findByRole("switch", { name: "Use acme in this project" });
  fireEvent.click(acme);
  await waitFor(() =>
    expect(hub.calls).toContainEqual([
      "sessions.mcpSetEnabled",
      { providerId: "own", projectId: "p1", server: "acme", enabled: false },
    ]),
  );
  await waitFor(() => expect(screen.getByText("Off")).toBeTruthy());
  expect(screen.queryByRole("button", { name: "Reconnect acme" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reconnect remote" }));
  await waitFor(() =>
    expect(hub.calls).toContainEqual([
      "sessions.mcpReconnect",
      { providerId: "own", projectId: "p1", server: "remote" },
    ]),
  );
});

it("asks Claude Code again on Refresh and offers the picker for two config folders", async () => {
  hub.providers = [provider("own", "~/.claude", true), provider("w", "~/.claude-work", false)];
  render(<McpServersSettings />);
  await screen.findByRole("list", { name: "MCP servers" });
  expect(screen.getByRole("combobox", { name: "Provider" })).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /Refresh/ })));
  await waitFor(() =>
    expect(hub.calls).toContainEqual(["sessions.mcpServers", { providerId: "own", refresh: true }]),
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Provider" }), { target: { value: "w" } });
  await waitFor(() =>
    expect(hub.calls).toContainEqual(["sessions.mcpServers", { providerId: "w" }]),
  );
});

it("shows a failed switch in its row, naming the server, and holds every switch while one is pending", async () => {
  render(<ProjectMcpServers project="p1" />);
  const acme = await screen.findByRole("switch", { name: "Use acme in this project" });
  let release!: () => void;
  hub.hold = new Promise<void>((resolve) => (release = resolve));
  hub.fail = "Claude Code couldn't switch it";
  fireEvent.click(acme);
  const remote = screen.getByRole("switch", { name: "Use remote in this project" });
  await waitFor(() => expect((remote as HTMLButtonElement).disabled).toBe(true));
  expect((acme as HTMLButtonElement).disabled).toBe(true);
  release();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toMatch(/^acme: Claude Code couldn't switch it/);
  expect(alert.closest("li")?.textContent).toContain("acme");
  await waitFor(() => expect((remote as HTMLButtonElement).disabled).toBe(false));
});

const needsAuth = () =>
  row({
    name: "remote",
    status: "needs-auth",
    transport: "http",
    target: "https://mcp.example.com",
    signIn: "http",
  });

it("opens the sign-in page in the tab it opened in the click", async () => {
  hub.servers = [needsAuth()];
  const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
  const open = vi.spyOn(window, "open").mockReturnValue(tab as never);
  render(<McpServersSettings />);
  fireEvent.click(await screen.findByRole("button", { name: "Sign in to remote" }));
  await waitFor(() => expect(tab.location.href).toBe("http://127.0.0.1:9/acme-sign-in"));
  expect(open).toHaveBeenCalledWith("about:blank", "_blank");
  expect(tab.opener).toBeNull();
  open.mockRestore();
});

it("offers the page as a link when the browser blocks the tab, while it waits", async () => {
  hub.servers = [needsAuth()];
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  render(<McpServersSettings />);
  fireEvent.click(await screen.findByRole("button", { name: "Sign in to remote" }));
  await waitFor(() => expect(hub.calls.some(([n]) => n === "sessions.mcpSignIn")).toBe(true));
  act(() =>
    mcpStore.dispatch({
      type: "sessions.mcpListed",
      providerId: "own",
      projectId: null,
      list: {
        checkedAt: new Date(Date.now() + 1000).toISOString(),
        signInAvailable: true,
        servers: [{ ...needsAuth(), flow: { id: "f1", state: "waiting", reason: null } }],
      },
    }),
  );
  const link = await screen.findByRole("link", { name: "Open the sign-in page" });
  expect(link.getAttribute("href")).toBe("http://127.0.0.1:9/acme-sign-in");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  expect(screen.getByText(/Finish signing in in the new tab/)).toBeTruthy();
  open.mockRestore();
});

it("names the terminal command, with the folder, when Claude Code can't sign in from dev-hub", async () => {
  hub.servers = [needsAuth()];
  hub.signInAvailable = false;
  hub.providers = [provider("w", "~/.claude-work", true, "/home/u/.claude-work")];
  render(<McpServersSettings />);
  const command = await screen.findByText(
    "CLAUDE_CONFIG_DIR=/home/u/.claude-work claude mcp login remote",
  );
  expect(command.tagName).toBe("CODE");
  expect(screen.queryByRole("button", { name: "Sign in to remote" })).toBeNull();
});

const waiting = (state: "waiting" | "expired") =>
  act(() =>
    mcpStore.dispatch({
      type: "sessions.mcpListed",
      providerId: "own",
      projectId: null,
      list: {
        checkedAt: new Date(Date.now() + 5000).toISOString(),
        signInAvailable: true,
        servers: [
          {
            ...needsAuth(),
            flow: {
              id: "f1",
              state,
              reason: state === "expired" ? "The sign-in wasn't finished in time." : null,
            },
          },
        ],
      },
    }),
  );

it("never sends the tab to an address that isn't https or on this machine", async () => {
  hub.servers = [needsAuth()];
  hub.authUrl = "javascript:alert(1)";
  const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
  const open = vi.spyOn(window, "open").mockReturnValue(tab as never);
  render(<McpServersSettings />);
  fireEvent.click(await screen.findByRole("button", { name: "Sign in to remote" }));
  await waitFor(() => expect(tab.close).toHaveBeenCalled());
  expect(tab.location.href).toBe("");
  open.mockRestore();
});

it("has Sign in alone on a needs-auth row, and Sign in again with the reason once it expired", async () => {
  hub.servers = [needsAuth()];
  render(<McpServersSettings />);
  await screen.findByRole("button", { name: "Sign in to remote" });
  expect(screen.queryByRole("button", { name: "Reconnect remote" })).toBeNull();
  await waitFor(() => expect(hub.calls.some(([n]) => n === "sessions.mcpServers")).toBe(true));
  waiting("expired");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The sign-in wasn't finished in time.",
  );
  expect(screen.getByText("Sign in again")).toBeTruthy();
});

it("takes a pasted address with Enter, and clears the field", async () => {
  hub.servers = [needsAuth()];
  render(<McpServersSettings />);
  await screen.findByRole("button", { name: "Sign in to remote" });
  waiting("waiting");
  const line = await screen.findByText("Finish signing in in the new tab…");
  expect(line.closest("[role=status]")).toBeTruthy();
  fireEvent.click(screen.getByText(/Paste the address you landed on/));
  const field = (await screen.findByLabelText(/Address you landed on/)) as HTMLInputElement;
  fireEvent.change(field, { target: { value: "http://localhost:9/callback?code=x" } });
  fireEvent.submit(field.closest("form")!);
  await waitFor(() =>
    expect(hub.calls).toContainEqual([
      "sessions.mcpSignInCallback",
      { flowId: "f1", url: "http://localhost:9/callback?code=x" },
    ]),
  );
  expect(field.value).toBe("");
});

it("builds the config from the fields, and holds none of it once the dialog closes", async () => {
  render(<ProjectMcpServers project="p1" />);
  fireEvent.click(await screen.findByRole("button", { name: /Add server/ }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "acme-new" } });
  fireEvent.change(screen.getByLabelText("Command"), { target: { value: "node" } });
  fireEvent.change(screen.getByLabelText("Arguments"), {
    target: { value: "server.js\n--fast\n" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Add variable/ }));
  fireEvent.change(screen.getByLabelText("Environment name 1"), { target: { value: "KEY" } });
  const value = screen.getByLabelText("Environment value 1") as HTMLInputElement;
  expect(value.type).toBe("password");
  fireEvent.change(value, { target: { value: "sekret-value" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Add server" }).at(-1)!);
  await waitFor(() =>
    expect(hub.calls).toContainEqual([
      "sessions.mcpAdd",
      {
        providerId: "own",
        projectId: "p1",
        scope: "local",
        name: "acme-new",
        config: JSON.stringify({
          command: "node",
          args: ["server.js", "--fast"],
          env: { KEY: "sekret-value" },
        }),
      },
    ]),
  );
  await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
  // Opened again, the dialog holds nothing of the last one.
  fireEvent.click(await screen.findByRole("button", { name: /Add server/ }));
  expect((await screen.findByLabelText("Name")) as HTMLInputElement).toHaveProperty("value", "");
  expect(screen.queryByLabelText("Environment name 1")).toBeNull();
  expect(document.body.innerHTML).not.toContain("sekret-value");
});

it("holds none of a cancelled draft either", async () => {
  render(<ProjectMcpServers project="p1" />);
  fireEvent.click(await screen.findByRole("button", { name: /Add server/ }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "half" } });
  fireEvent.click(screen.getByRole("button", { name: /Add variable/ }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
  fireEvent.click(await screen.findByRole("button", { name: /Add server/ }));
  expect(((await screen.findByLabelText("Name")) as HTMLInputElement).value).toBe("");
  expect(screen.queryByLabelText("Environment name 1")).toBeNull();
});

it("keeps the dialog open and Cancel off while the server is being added, and shows a failure after", async () => {
  let release = () => {};
  hub.hold = new Promise<void>((r) => (release = r));
  hub.fail = "Claude Code didn't add x";
  render(<ProjectMcpServers project="p1" />);
  fireEvent.click(await screen.findByRole("button", { name: /Add server/ }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "x" } });
  fireEvent.change(screen.getByLabelText("Command"), { target: { value: "node" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Add server" }).at(-1)!);
  await waitFor(() => expect(hub.calls.some(([n]) => n === "sessions.mcpAdd")).toBe(true));
  expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape" });
  expect(screen.getByLabelText("Name")).toBeTruthy();
  release();
  expect(await screen.findByText(/Claude Code didn't add x/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

it("names the rows that have a value but no name, or a name twice, and focuses the first", async () => {
  render(<ProjectMcpServers project="p1" />);
  fireEvent.click(await screen.findByRole("button", { name: /Add server/ }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "x" } });
  fireEvent.change(screen.getByLabelText("Command"), { target: { value: "node" } });
  const add = () => fireEvent.click(screen.getAllByRole("button", { name: "Add server" }).at(-1)!);
  fireEvent.click(screen.getByRole("button", { name: /Add variable/ }));
  fireEvent.change(screen.getByLabelText("Environment value 1"), { target: { value: "v" } });
  add();
  expect(await screen.findByText(/Give each value a name; names must differ/)).toBeTruthy();
  const first = screen.getByLabelText("Environment name 1");
  expect(first.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(first);
  // The same name twice.
  fireEvent.change(first, { target: { value: "K" } });
  fireEvent.click(screen.getByRole("button", { name: /Add variable/ }));
  fireEvent.change(screen.getByLabelText("Environment name 2"), { target: { value: "K" } });
  add();
  await waitFor(() =>
    expect(screen.getByLabelText("Environment name 2").getAttribute("aria-invalid")).toBe("true"),
  );
  expect(hub.calls.some(([n]) => n === "sessions.mcpAdd")).toBe(false);
});

it("labels the transports and takes a URL as one", async () => {
  render(<ProjectMcpServers project="p1" />);
  fireEvent.click(await screen.findByRole("button", { name: /Add server/ }));
  fireEvent.change(await screen.findByLabelText("Transport"), { target: { value: "http" } });
  expect(screen.getByRole("option", { name: "HTTP (a URL)" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "SSE (a URL)" })).toBeTruthy();
  const url = screen.getByLabelText("URL") as HTMLInputElement;
  expect(url.type).toBe("url");
  expect(url.placeholder).toBe("https://…");
});

it("offers the user-wide page only the user scope, and removes only what Claude Code can", async () => {
  hub.servers = [
    ...(hub.servers as McpServerRow[]).map((s) =>
      s.name === "remote" ? { ...s, removable: "project" as const } : s,
    ),
    row({ name: "plug", scope: "plugin", removable: null }),
  ];
  render(<McpServersSettings />);
  fireEvent.click(await screen.findByRole("button", { name: /Add server/ }));
  const scope = (await screen.findByLabelText("Keep it for")) as HTMLSelectElement;
  expect([...scope.options].map((o) => o.value)).toEqual(["user"]);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  // A project's server is the project's page's to remove; a plugin's is nobody's here.
  expect(screen.queryByRole("button", { name: "More for remote" })).toBeNull();
  expect(screen.queryByRole("button", { name: "More for plug" })).toBeNull();
  expect(screen.getByRole("button", { name: "More for acme" })).toBeTruthy();
});

it("shows a failed removal in the row and keeps the other rows from moving meanwhile", async () => {
  let release = () => {};
  hub.hold = new Promise<void>((r) => (release = r));
  hub.fail = "Claude Code didn't remove acme";
  render(<ProjectMcpServers project="p1" />);
  const more = await screen.findByRole("button", { name: "More for acme" });
  fireEvent.pointerDown(more, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
  await waitFor(() => expect(hub.calls.some(([n]) => n === "sessions.mcpRemove")).toBe(true));
  expect(
    (screen.getByRole("switch", { name: "Use remote in this project" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  release();
  expect(await screen.findByText(/acme: .*didn't remove acme/)).toBeTruthy();
});

it("puts the row's menu last, after Reconnect", async () => {
  render(<ProjectMcpServers project="p1" />);
  const remote = (await screen.findByText("remote")).closest("li")!;
  const buttons = within(remote).getAllByRole("button");
  expect(buttons.at(-1)?.getAttribute("aria-label")).toBe("More for remote");
  expect(buttons.at(-2)?.getAttribute("aria-label")).not.toBe("More for remote");
});

it("says what is wrong with a field before sending anything", async () => {
  render(<McpServersSettings />);
  fireEvent.click(await screen.findByRole("button", { name: /Add server/ }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "-bad" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Add server" }).at(-1)!);
  expect(await screen.findByText(/not starting with -/)).toBeTruthy();
  expect(screen.getByText("Give the command to run.")).toBeTruthy();
  expect(hub.calls.some(([n]) => n === "sessions.mcpAdd")).toBe(false);
});

it("asks before it removes a server, and says where it is deleted from", async () => {
  render(<McpServersSettings />);
  const more = await screen.findByRole("button", { name: "More for acme" });
  fireEvent.pointerDown(more, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
  expect(
    await screen.findByText(
      /Claude Code deletes it from your user config; running sessions keep it/,
    ),
  ).toBeTruthy();
  expect(hub.calls.some(([n]) => n === "sessions.mcpRemove")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(hub.calls).toContainEqual([
      "sessions.mcpRemove",
      { providerId: "own", scope: "user", name: "acme" },
    ]),
  );
});
