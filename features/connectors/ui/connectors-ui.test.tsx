// @vitest-environment happy-dom
// Connectors in the browser: the stores' pure steps, how a link's status and
// rule read, "Use the target's states", the project's mark, Settings' Data
// connectors (forms drawn from a kind's setup fields), a project's Ticket
// source part (the rule drawn from the connection's fields) and unsent edits,
// on a hub whose verbs are faked here.

import type { HubEvent } from "@dev-hub/core/client";
import { optionsOf, pickOption } from "@dev-hub/core/ui/testing";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Connection, Field, Kind, Link, Target, Unsent } from "../contract.ts";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  links: [] as object[],
  connections: [] as object[],
  targets: [] as object[],
  detached: {} as Record<string, number>,
  tested: {} as object,
  unsent: [] as object[],
  enrichments: [] as any[],
  enriched: [] as any[],
  fail: {} as Record<string, string>,
  answer: {} as Record<string, unknown>,
  listeners: new Set<(e: HubEvent) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (hub.fail[name]) throw new Error(hub.fail[name]);
      if (name in hub.answer) return hub.answer[name];
      switch (name) {
        case "connectors.links":
          return { links: hub.links };
        case "connectors.connections":
          return { connections: hub.connections };
        case "connectors.kinds":
          return { kinds: [linearKind, customKind] };
        case "projects.list":
          return {
            projects: [
              { id: "p1", name: "dev-hub", path: "/w/dev-hub", hidden: false },
              { id: "p2", name: "guild", path: "/w/guild", hidden: false },
            ],
          };
        case "connectors.targets":
          return { targets: hub.targets };
        case "connectors.link":
          return { link: link({ projectId: input.projectId }) };
        case "connectors.configure":
          return { link: link({ agentsWrite: input.agentsWrite ?? false }) };
        case "connectors.edit":
          return { connection: connection({ id: input.id }) };
        case "hub.customisations":
          return {
            customisations: [
              {
                document: {
                  states: [
                    { name: "todo", category: "open" },
                    { name: "parked", category: "open" },
                    { name: "unused", category: "open" },
                  ],
                  fields: [],
                },
              },
            ],
          };
        case "tickets.list":
          return { tickets: [{ state: "parked" }] };
        case "connectors.detached":
          return { targets: hub.detached };
        case "connectors.test":
          return hub.tested;
        case "connectors.undoMapping":
          return { restored: 3, skipped: 0 };
        case "connectors.enrichments":
          return {
            enrichments: hub.enrichments.filter((e: any) => e.projectId === input.projectId),
          };
        case "connectors.enriched":
          return { tickets: hub.enriched.filter((e: any) => e.projectId === input.projectId) };
        case "connectors.unsent":
          return { unsent: hub.unsent.filter((u: any) => u.projectId === input.projectId) };
        default:
          return {};
      }
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const data = await import("./data.ts");
const { statusOf, ruleText } = await import("./parts.tsx");
const { SourceMark } = await import("./mark.tsx");
const { ConnectorsSettings } = await import("./ConnectorsSettings.tsx");
const { ProjectSource } = await import("./ProjectSource.tsx");
const { UnsentCardMark, UnsentEdits } = await import("./unsent.tsx");
const { EnrichedLine, ProjectEnrichments } = await import("./enrichments.tsx");
const { emptyState } = await import("@dev-hub/core/client");

const NOW = Date.parse("2026-11-30T10:00:00Z");

const linearRule: Field[] = [
  {
    name: "whose",
    label: "Whose issues",
    type: "choice",
    required: true,
    choices: [
      { value: "me", label: "Assigned to me" },
      { value: "anyone", label: "Anyone's" },
    ],
  },
  { name: "label", label: "Only issues with the label", type: "text" },
];

const linearKind: Kind = {
  kind: "linear",
  label: "Linear",
  setup: [{ name: "key", label: "Personal API key", type: "secret", required: true }],
};

const customKind: Kind = {
  kind: "custom",
  label: "Custom",
  setup: [
    { name: "command", label: "Command", type: "path", required: true },
    { name: "args", label: "Arguments", type: "args" },
    {
      name: "interval",
      label: "Ask for changes every",
      type: "choice",
      choices: [
        { value: "1", label: "1 minute" },
        { value: "5", label: "5 minutes" },
        { value: "15", label: "15 minutes" },
      ],
    },
  ],
};

function connection(over: Partial<Connection> = {}): Connection {
  return {
    id: "linear-acme",
    kind: "linear",
    kindLabel: "Linear",
    label: "Acme",
    account: "Ann",
    canWrite: true,
    values: {},
    hasSecret: true,
    rule: linearRule,
    writes: ["title", "state"],
    intervalMinutes: 1,
    state: "ok",
    stateText: null,
    checkedAt: "2026-11-30T09:00:00Z",
    links: 1,
    enriches: null,
    ...over,
  };
}

const custom = (over: Partial<Connection> = {}) =>
  connection({
    id: "custom-tasks",
    kind: "custom",
    kindLabel: "Custom",
    label: "Tasks",
    account: "/Users/ann/tasks.json",
    hasSecret: false,
    values: { command: "/Users/ann/bin/tasks", args: ["--file", "x.json"], interval: "5" },
    rule: [{ name: "mine", label: "Only mine", type: "boolean" }],
    writes: [],
    links: 0,
    ...over,
  });

function link(over: Partial<Link> = {}): Link {
  return {
    projectId: "p1",
    connectionId: "linear-acme",
    connectionLabel: "Acme",
    label: "Linear",
    kind: "linear",
    target: "t1",
    targetKey: "ENG",
    targetName: "Engineering",
    rule: { whose: "me" },
    syncedAt: "2026-11-30T09:59:20Z",
    error: null,
    errorKind: null,
    retryAt: null,
    note: null,
    tickets: 42,
    detached: 0,
    states: [],
    missingStates: [],
    description: true,
    mappingSet: false,
    undo: null,
    agentsWrite: false,
    unsent: 0,
    ...over,
  };
}

const target: Target = {
  id: "t1",
  key: "ENG",
  name: "Engineering",
  states: [
    { name: "Todo", slug: "todo", category: "open" },
    { name: "In Review", slug: "in_review", category: "open" },
    { name: "Done", slug: "done", category: "done" },
  ],
};

function emit(event: HubEvent) {
  act(() => {
    for (const l of hub.listeners) l(event);
    data.linksStore.flush();
    data.connectionsStore.flush();
    data.unsentStore.flush();
    data.enrichmentsStore.flush();
    data.enrichedStore.flush();
  });
}

function unsentEdit(over: Partial<Unsent> = {}): Unsent {
  return {
    id: "u1",
    projectId: "p1",
    ticketId: "t1",
    key: "ENG-1",
    parts: ["title"],
    change: { title: "Mine" },
    before: { title: "Before", state: "todo", fields: {} },
    author: { kind: "person" },
    status: "waiting",
    reason: "Linear can't be reached",
    at: "2026-11-30T09:59:00Z",
    triedAt: "2026-11-30T09:59:00Z",
    ...over,
  };
}

const called = (name: string) => hub.calls.find((c) => c.name === name);

beforeEach(() => {
  hub.calls = [];
  hub.links = [];
  hub.connections = [];
  hub.targets = [target];
  hub.detached = {};
  hub.tested = {};
  hub.unsent = [];
  hub.enrichments = [];
  hub.enriched = [];
  hub.fail = {};
  hub.answer = {};
});

afterEach(() => {
  cleanup();
  data.loadState.set({ state: "loading" });
});

describe("the stores' steps", () => {
  it("upserts a link by project, drops it on unlink and project removal", () => {
    const a = link();
    let state = data.applyLink(emptyState, { type: "connectors.link", link: a });
    expect(state.items.get("p1")).toBe(a);
    expect(data.applyLink(state, { type: "tickets.upserted" } as HubEvent)).toBe(state);
    state = data.applyLink(state, { type: "connectors.unlinked", projectId: "p1" });
    expect(state.ids).toEqual([]);
    state = data.applyLink(state, { type: "connectors.link", link: a });
    state = data.applyLink(state, { type: "projects.removed", id: "p1" } as HubEvent);
    expect(state.ids).toEqual([]);
  });

  it("upserts and removes connections by id", () => {
    const c = connection();
    let state = data.applyConnection(emptyState, { type: "connectors.connection", connection: c });
    expect(state.items.get("linear-acme")).toBe(c);
    state = data.applyConnection(state, { type: "connectors.connectionRemoved", id: c.id });
    expect(state.ids).toEqual([]);
  });

  it("keeps one ticket's unsent list per ticket, dropping it once none is left", () => {
    const u = unsentEdit();
    const event = (unsent: Unsent[]) =>
      ({ type: "connectors.unsent", projectId: "p1", ticketId: "t1", unsent }) as const;
    let state = data.applyUnsent(emptyState, event([u]));
    expect(state.items.get("t1")).toEqual([u]);
    expect(data.applyUnsent(state, { type: "tickets.upserted" } as HubEvent)).toBe(state);
    state = data.applyUnsent(state, event([]));
    expect(state.items.has("t1")).toBe(false);
  });
});

describe("a link in plain words", () => {
  it("reads quietly while it syncs, and names its source when it doesn't", () => {
    expect(statusOf(link({ detached: 2 }), NOW)).toEqual({
      ok: true,
      label: "Synced",
      detail: "Synced 40 s ago · 42 tickets · 2 detached",
    });
    const key = statusOf(link({ error: "Linear refused the key", errorKind: "key" }), NOW);
    expect(key).toMatchObject({ ok: false, label: "Not syncing", action: "key" });
    expect(key.detail).toMatch(/until the key is replaced/);
    const net = statusOf(
      link({ label: "Tasks", error: "x", errorKind: "network", retryAt: "2026-11-30T10:02:00Z" }),
      NOW,
    );
    expect(net).toMatchObject({ ok: false, action: "sync" });
    expect(net.detail).toMatch(/^Tasks can't be reached; trying again at /);
  });

  it("says the rule by the connection's fields", () => {
    expect(ruleText(linearRule, { whose: "anyone", label: "bug" })).toBe(
      "Anyone's, Only issues with the label: bug",
    );
    expect(ruleText([{ name: "mine", label: "Only mine", type: "boolean" }], { mine: true })).toBe(
      "Only mine",
    );
    expect(ruleText(linearRule, {})).toBe("Every open record");
  });

  it("uses the target's states in workflow order, then the project's own that hold tickets", () => {
    const own = [
      { name: "todo", category: "open" as const },
      { name: "parked", category: "open" as const },
      { name: "unused", category: "open" as const },
    ];
    expect(data.statesWith(target.states, own, new Set(["parked", "todo"]))).toEqual([
      { name: "todo", category: "open" },
      { name: "in_review", category: "open" },
      { name: "done", category: "done" },
      { name: "parked", category: "open" },
    ]);
  });
});

describe("the project's source mark", () => {
  it("shows nothing for a project that isn't linked", async () => {
    const { container } = render(<SourceMark id="p1" passive />);
    await waitFor(() => expect(data.loadState.get().state).toBe("ready"));
    expect(container.textContent).toBe("");
  });

  it("is quiet while it syncs and warns when it doesn't, then follows its events", async () => {
    hub.links = [link()];
    render(<SourceMark id="p1" passive />);
    expect(await screen.findByLabelText("Synced with Linear: ENG")).toBeTruthy();
    emit({
      type: "connectors.link",
      link: link({ error: "Linear refused the key", errorKind: "key" }),
    });
    expect(screen.getByLabelText("Linear: not syncing").getAttribute("title")).toMatch(
      /Not syncing: Linear refused the key/,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("on the board, offers Sync now, and counts unsent edits", async () => {
    hub.links = [link({ label: "Tasks", unsent: 3 })];
    render(<SourceMark id="p1" passive={false} />);
    const trigger = await screen.findByRole("button", { name: "Tasks: synced with ENG; 3 unsent" });
    expect(trigger.textContent).toContain("3 unsent");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Sync now" }));
    await waitFor(() =>
      expect(hub.calls).toContainEqual({ name: "connectors.sync", input: { projectId: "p1" } }),
    );
  });
});

describe("Settings, Data connectors", () => {
  it("names the next step when nothing is connected", async () => {
    render(<ConnectorsSettings />);
    expect(await screen.findByText("No ticket source connected yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a connection" })).toBeTruthy();
  });

  it("lists each connection with its kind, account, state and projects, and tests it", async () => {
    hub.connections = [
      connection({ state: "refused", stateText: "Key refused", links: 2 }),
      custom(),
    ];
    render(<ConnectorsSettings />);
    expect(await screen.findByText("Acme · Linear")).toBeTruthy();
    expect(screen.getByText("Ann · 2 projects")).toBeTruthy();
    expect(screen.getByText("Key refused")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Replace the key" })).toBeTruthy();
    expect(screen.getByText("Tasks · Custom")).toBeTruthy();
    expect(screen.getByText("/Users/ann/tasks.json · no project uses it")).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("button", { name: /Tasks · Custom/ }), {
      button: 0,
      ctrlKey: false,
    });
    const menu = await screen.findByRole("menu");
    // Custom takes no key: nothing to replace.
    expect(within(menu).queryByRole("menuitem", { name: "Replace the key" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Test" }));
    expect(await screen.findByText("It answered just now: 1 target (ENG).")).toBeTruthy();
    expect(hub.calls).toContainEqual({
      name: "connectors.targets",
      input: { connectionId: "custom-tasks" },
    });
  });

  it("confirms a changed command", async () => {
    hub.connections = [
      custom({ state: "changed", stateText: "The command changed since you set it" }),
    ];
    render(<ConnectorsSettings />);
    expect(await screen.findByText("The command changed since you set it")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm command" }));
    await waitFor(() =>
      expect(hub.calls).toContainEqual({ name: "connectors.edit", input: { id: "custom-tasks" } }),
    );
  });

  it("removes a connection after asking, names the projects of one in use, and shows a refusal", async () => {
    hub.connections = [connection(), custom()];
    hub.links = [link()];
    render(<ConnectorsSettings />);
    const open = async (name: RegExp) => {
      fireEvent.pointerDown(await screen.findByRole("button", { name }), {
        button: 0,
        ctrlKey: false,
      });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Remove…" }));
      return screen.findByRole("alertdialog");
    };
    const inUse = await open(/Acme · Linear/);
    expect(inUse.textContent).toMatch(/Acme · Linear is in use/);
    expect(within(inUse).getByRole("button", { name: "dev-hub" })).toBeTruthy();
    expect(within(inUse).queryByRole("button", { name: "Remove" })).toBeNull();
    fireEvent.click(within(inUse).getByRole("button", { name: "Close" }));
    hub.fail["connectors.remove"] = "1 project follows this connection; unlink them first";
    const dialog = await open(/Tasks · Custom/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/unlink them first/);
    expect(called("connectors.remove")!.input).toEqual({ id: "custom-tasks" });
  });

  it("offers the kinds, each with what it asks for", async () => {
    render(<ConnectorsSettings item="new" />);
    const linear = await screen.findByRole("button", { name: "Linear" });
    expect(linear.getAttribute("aria-describedby")).toBe("kind-linear-asks");
    expect(screen.getByText("Asks for Personal API key")).toBeTruthy();
    expect(screen.getByText(/^Asks for Command, Arguments/)).toBeTruthy();
  });

  it("draws Linear's form from its fields: the key in a password field, tested on save", async () => {
    hub.answer["connectors.add"] = { connection: connection(), targets: [target] };
    render(<ConnectorsSettings item="new:linear" />);
    const key = (await screen.findByLabelText("Personal API key")) as HTMLInputElement;
    expect(key.type).toBe("password");
    const save = screen.getByRole("button", { name: "Test and save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(key, { target: { value: "lin_api_secret" } });
    fireEvent.click(save);
    expect(await screen.findByText("Saved Acme · Linear")).toBeTruthy();
    expect(called("connectors.add")!.input).toEqual({
      kind: "linear",
      values: {},
      secret: "lin_api_secret",
    });
    expect(screen.getByText("dev-hub may write back: title, state.")).toBeTruthy();
    expect(screen.getByText("1 target to follow: ENG · Engineering.")).toBeTruthy();
  });

  it("draws Custom's form from its fields: a path, arguments by line, a choice", async () => {
    hub.answer["connectors.add"] = { connection: custom(), targets: [] };
    render(<ConnectorsSettings item="new:custom" />);
    const command = (await screen.findByLabelText("Command")) as HTMLInputElement;
    expect(command.type).toBe("text");
    expect(screen.queryByLabelText(/key/i)).toBeNull();
    fireEvent.change(command, { target: { value: "/Users/ann/bin/tasks" } });
    expect(screen.getByText("/Users/ann/bin/tasks", { selector: "p" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Arguments (optional)"), {
      target: { value: "--file\n\nx.json\n" },
    });
    const every = screen.getByRole("combobox", { name: "Ask for changes every (optional)" });
    expect(optionsOf(every)).toEqual(["1 minute", "5 minutes", "15 minutes"]);
    pickOption(every, "5 minutes");
    fireEvent.change(screen.getByLabelText("Name (optional)"), { target: { value: "Tasks" } });
    fireEvent.click(screen.getByRole("button", { name: "Test and save" }));
    expect(await screen.findByText("Saved Tasks · Custom")).toBeTruthy();
    expect(called("connectors.add")!.input).toEqual({
      kind: "custom",
      label: "Tasks",
      values: { command: "/Users/ann/bin/tasks", args: ["--file", "x.json"], interval: "5" },
    });
    expect(screen.getByText("It reads only: edits of its tickets stay in dev-hub.")).toBeTruthy();
  });

  it("edits a connection with its values filled in and without the secret", async () => {
    hub.connections = [custom()];
    render(<ConnectorsSettings item="edit:custom-tasks" />);
    expect(((await screen.findByLabelText("Command")) as HTMLInputElement).value).toBe(
      "/Users/ann/bin/tasks",
    );
    expect((screen.getByLabelText("Arguments (optional)") as HTMLTextAreaElement).value).toBe(
      "--file\nx.json",
    );
    fireEvent.click(screen.getByRole("button", { name: "Test and save" }));
    await waitFor(() => expect(called("connectors.edit")).toBeTruthy());
    expect(called("connectors.edit")!.input).toEqual({
      id: "custom-tasks",
      label: "Tasks",
      values: { command: "/Users/ann/bin/tasks", args: ["--file", "x.json"], interval: "5" },
    });
  });

  it("replaces a key in a field of its own, never filled back in", async () => {
    hub.connections = [connection()];
    render(<ConnectorsSettings item="key:linear-acme" />);
    const field = (await screen.findByLabelText("Personal API key")) as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field.value).toBe("");
    fireEvent.change(field, { target: { value: "lin_api_new" } });
    fireEvent.click(screen.getByRole("button", { name: "Test and save" }));
    await waitFor(() =>
      expect(hub.calls).toContainEqual({
        name: "connectors.setSecret",
        input: { id: "linear-acme", secret: "lin_api_new" },
      }),
    );
  });
});

describe("a project's Ticket source", () => {
  it("links the project step by step with the rule drawn from the connection, then uses the target's states", async () => {
    hub.connections = [connection()];
    render(<ProjectSource project="p2" />);
    fireEvent.click(await screen.findByRole("button", { name: "Link a source" }));
    await screen.findByText(/todo, in_review, done/);
    expect(hub.calls).toContainEqual({
      name: "connectors.targets",
      input: { connectionId: "linear-acme" },
    });
    const whose = screen.getByRole("combobox", { name: "Whose issues" });
    expect(whose.textContent).toBe("Assigned to me");
    pickOption(whose, "Anyone's");
    fireEvent.change(screen.getByLabelText("Only issues with the label (optional)"), {
      target: { value: " bug " },
    });
    fireEvent.click(screen.getByRole("switch", { name: "5. Agents may write to Linear" }));
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    await waitFor(() => expect(called("hub.customise")).toBeTruthy());
    expect(called("connectors.link")!.input).toEqual({
      projectId: "p2",
      connectionId: "linear-acme",
      target: "t1",
      rule: { whose: "anyone", label: "bug" },
      agentsWrite: true,
    });
    expect(called("hub.customise")!.input.document.states).toEqual([
      { name: "todo", category: "open" },
      { name: "in_review", category: "open" },
      { name: "done", category: "done" },
      { name: "parked", category: "open" },
    ]);
  });

  it("draws another connection's rule fields, and offers no agents switch where it can't write", async () => {
    hub.connections = [custom()];
    render(<ProjectSource project="p2" />);
    fireEvent.click(await screen.findByRole("button", { name: "Link a source" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Only mine" }));
    expect(screen.queryByRole("combobox", { name: "Whose issues" })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Agents may write/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    await waitFor(() => expect(called("connectors.link")).toBeTruthy());
    expect(called("connectors.link")!.input.rule).toEqual({ mine: true });
  });

  it("warns that detached tickets come back in step, and asks before linking", async () => {
    hub.connections = [connection()];
    hub.detached = { ENG: 14 };
    render(<ProjectSource project="p2" />);
    fireEvent.click(await screen.findByRole("button", { name: "Link a source" }));
    expect(await screen.findByText("14 tickets from ENG come back in step")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/Bring 14 detached tickets back in step\?/);
    expect(called("connectors.link")).toBeUndefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Link" }));
    await waitFor(() => expect(called("connectors.link")).toBeTruthy());
  });

  it("shows the link's row, tests it now, and changes its rule", async () => {
    hub.connections = [connection()];
    hub.links = [link()];
    hub.tested = {
      summary: "Read from 2 of ENG's issues",
      preview: [
        { title: "ENG-7 · One", rows: [] },
        { title: "ENG-6 · Two", rows: [] },
      ],
    };
    render(<ProjectSource project="p1" />);
    expect(await screen.findByText("In Acme · Assigned to me, open records")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(
      await screen.findByText("Read from 2 of ENG's issues just now: ENG-7, ENG-6."),
    ).toBeTruthy();
    expect(called("connectors.test")!.input).toEqual({ project: "p1", refresh: true });
    hub.tested = {
      error: { kind: "key", message: "Linear refused the key", action: "Replace the key." },
    };
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText("Replace the key.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByLabelText("Only issues with the label (optional)"), {
      target: { value: "bug" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save the rule" }));
    await waitFor(() =>
      expect(hub.calls).toContainEqual({
        name: "connectors.configure",
        input: { projectId: "p1", rule: { whose: "me", label: "bug" } },
      }),
    );
  });

  it("shows the last mapping change, and undoes it after asking", async () => {
    hub.connections = [connection()];
    hub.links = [
      link({
        undo: { at: "2026-11-30T09:58:00Z", fields: ["owner"], labels: ["Owner"], replaced: 12 },
      }),
    ];
    render(<ProjectSource project="p1" />);
    expect(
      await screen.findByText(
        "Owner became Linear's; 12 tickets had a dev-hub value there, which Linear's replaced.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/The dev-hub values it replaced in Owner are written back/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Undone: 3 values written back.")).toBeTruthy();
  });

  it("switches agents' writing to the source on the link", async () => {
    hub.connections = [connection()];
    hub.links = [link()];
    render(<ProjectSource project="p1" />);
    const toggle = await screen.findByRole("switch", { name: "Agents may write to Linear" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(hub.calls).toContainEqual({
        name: "connectors.configure",
        input: { projectId: "p1", agentsWrite: true },
      }),
    );
  });
});

describe("unsent edits", () => {
  it("shows a ticket's unsent edits with why, and sends or drops one after asking", async () => {
    hub.links = [link({ unsent: 2 })];
    hub.unsent = [
      unsentEdit(),
      unsentEdit({
        id: "u2",
        parts: ["description"],
        change: { fields: { description: "My text\nmore" } },
        before: { title: "Before", state: "todo", fields: { description: "Linear's text" } },
        status: "conflict",
        reason: "Linear changed its description",
      }),
    ];
    render(<UnsentEdits id="t1" />);
    expect(await screen.findByText("2 unsent edits")).toBeTruthy();
    expect(screen.getByText("Waiting for Linear")).toBeTruthy();
    expect(screen.getByText("Linear changed it too")).toBeTruthy();
    expect(screen.getByTitle("Linear's text").textContent).toBe("Linear now: Linear's text");
    expect(screen.getByTitle(/^My text/).textContent).toBe("Yours: My text\nmore");
    fireEvent.click(screen.getByRole("button", { name: "Send now" }));
    await waitFor(() =>
      expect(hub.calls).toContainEqual({
        name: "connectors.send",
        input: { projectId: "p1", id: "u1" },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Send anyway…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/replaces Linear's value/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Send anyway" }));
    await waitFor(() =>
      expect(hub.calls).toContainEqual({
        name: "connectors.send",
        input: { projectId: "p1", id: "u2" },
      }),
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Drop…" })[0]!);
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Drop" }),
    );
    await waitFor(() =>
      expect(hub.calls).toContainEqual({
        name: "connectors.drop",
        input: { projectId: "p1", id: "u1" },
      }),
    );
    emit({ type: "connectors.unsent", projectId: "p1", ticketId: "t1", unsent: [] });
    expect(screen.queryByText(/unsent edit/)).toBeNull();
  });

  it("names the link's own source, and shows a state by its label", async () => {
    hub.links = [link({ label: "Tasks", unsent: 1 })];
    hub.unsent = [
      unsentEdit({
        parts: ["state"],
        change: { state: "in_review" },
        before: { title: "Before", state: "in_progress", fields: {} },
        status: "conflict",
        reason: "Tasks changed its state",
      }),
    ];
    render(<UnsentEdits id="t1" />);
    expect((await screen.findByTitle("In review")).textContent).toBe("Yours: In review");
    expect(screen.getByTitle("In progress").textContent).toBe("Tasks now: In progress");
    expect(screen.getByText("Tasks changed it too")).toBeTruthy();
  });

  it("marks a ticket's card, and an edit kept on re-attach by its own label", async () => {
    hub.links = [link({ unsent: 1 })];
    hub.unsent = [
      unsentEdit({ status: "detached", reason: "Edited here while ENG-1 was detached" }),
    ];
    render(
      <>
        <UnsentCardMark id="t1" />
        <UnsentEdits id="t1" />
      </>,
    );
    const mark = await screen.findByText("1 unsent edit", { selector: "span" });
    expect(mark.parentElement!.getAttribute("title")).toMatch(/not in Linear yet/);
    expect(screen.getByText("Edited while detached")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send anyway…" }));
    expect((await screen.findByRole("alertdialog")).textContent).toMatch(
      /edited here while ENG-1 was detached/,
    );
  });
});

describe("enrichments: fields a command fills", () => {
  const pages = () =>
    custom({
      id: "custom-pages",
      label: "Review pages",
      enriches: [
        { name: "triage", label: "Triage" },
        { name: "plan", label: "Plan" },
        { name: "pr", label: "PR" },
      ],
    });
  const structure = {
    customisations: [
      {
        document: {
          states: [{ name: "todo", category: "open" }],
          fields: [
            { name: "description", label: "Description", type: "markdown" },
            { name: "triage", label: "Triage", type: "link" },
            { name: "reviewplan", label: "Review plan", type: "link" },
            { name: "pr", label: "PR", type: "link" },
            { name: "notes", label: "Notes", type: "comments" },
          ],
        },
      },
    ],
  };
  const enrichment = (over: object = {}) => ({
    id: "enrich-1",
    projectId: "p1",
    connectionId: "custom-pages",
    label: "Review pages",
    fields: [
      { name: "triage", label: "Triage", field: "triage" },
      { name: "plan", label: "Plan", field: "reviewplan" },
      { name: "pr", label: "PR", field: null },
    ],
    intervalMinutes: 5,
    checkedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    tickets: 45,
    failing: 0,
    error: null,
    ...over,
  });

  it("points to Data connectors while no command fills fields", async () => {
    hub.connections = [connection()];
    render(<ProjectEnrichments project="p1" />);
    expect(await screen.findByText("No fields filled by a command")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a connection" })).toBeTruthy();
  });

  it("maps each of the command's values to a field of the project, and saves it", async () => {
    hub.connections = [connection(), pages()];
    hub.answer["hub.customisations"] = structure;
    render(<ProjectEnrichments project="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Fill fields from a command" }));
    const plan = await screen.findByLabelText("Plan");
    // A comment thread can't take a value.
    expect(within(plan).queryByText("Notes")).toBeNull();
    fireEvent.change(screen.getByLabelText("Triage"), { target: { value: "triage" } });
    fireEvent.change(plan, { target: { value: "reviewplan" } });
    hub.answer["connectors.enrich"] = { enrichment: enrichment() };
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(called("connectors.enrich")).toBeTruthy());
    expect(called("connectors.enrich")!.input).toEqual({
      projectId: "p1",
      connectionId: "custom-pages",
      fields: { triage: "triage", plan: "reviewplan", pr: null },
    });
  });

  it("shows an enrichment's mapping and status, says why it stopped, and removes it after asking", async () => {
    hub.connections = [pages()];
    hub.enrichments = [enrichment()];
    render(<ProjectEnrichments project="p1" />);
    expect(await screen.findByText("Triage → triage, Plan → reviewplan")).toBeTruthy();
    expect(screen.getByText(/Checked 45 tickets 3 min ago · every 5 min/)).toBeTruthy();
    emit({
      type: "connectors.enrichments",
      projectId: "p1",
      enrichments: [enrichment({ error: "The command changed since you set it" })],
    });
    expect(screen.getByText("Stopped: The command changed since you set it")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    expect(called("connectors.unenrich")).toBeUndefined();
    fireEvent.click(await screen.findByRole("button", { name: "Stop filling" }));
    await waitFor(() =>
      expect(called("connectors.unenrich")!.input).toEqual({
        projectId: "p1",
        connectionId: "custom-pages",
      }),
    );
  });

  it("on a ticket's page: each answer, a failure in words, and Refresh", async () => {
    const at = new Date(Date.now() - 2 * 60_000).toISOString();
    hub.enrichments = [enrichment()];
    hub.enriched = [
      {
        projectId: "p1",
        ticketId: "t1",
        statuses: [{ enrichmentId: "enrich-1", label: "Review pages", checkedAt: at, error: null }],
      },
    ];
    const { container } = render(<EnrichedLine id="t2" />);
    render(<EnrichedLine id="t1" />);
    expect(await screen.findByText(/checked 2 min ago/)).toBeTruthy();
    // A ticket no enrichment answered for shows nothing.
    expect(container.textContent).toBe("");
    hub.answer["connectors.refreshTicket"] = {
      statuses: [
        { enrichmentId: "enrich-1", label: "Review pages", checkedAt: at, error: "not signed in" },
      ],
    };
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(/failed: not signed in/)).toBeTruthy();
    expect(called("connectors.refreshTicket")!.input).toEqual({ projectId: "p1", ticketId: "t1" });
  });
});

describe("the enrichment stores' steps", () => {
  it("keeps a project's enrichments and a ticket's answers, dropping them when none is left", () => {
    let state = emptyState as any;
    state = data.applyEnrichments(state, {
      type: "connectors.enrichments",
      projectId: "p1",
      enrichments: [{ id: "e1" }],
    });
    expect(state.items.get("p1")).toEqual([{ id: "e1" }]);
    state = data.applyEnrichments(state, { type: "projects.removed", id: "p1" });
    expect(state.ids).toEqual([]);
    let answers = emptyState as any;
    answers = data.applyEnriched(answers, {
      type: "connectors.enriched",
      projectId: "p1",
      ticketId: "t1",
      statuses: [{ enrichmentId: "e1" }],
    });
    expect(answers.items.get("t1")).toEqual({
      projectId: "p1",
      statuses: [{ enrichmentId: "e1" }],
    });
    answers = data.applyEnriched(answers, {
      type: "connectors.enriched",
      projectId: "p1",
      ticketId: "t1",
      statuses: [],
    });
    expect(answers.ids).toEqual([]);
  });
});
