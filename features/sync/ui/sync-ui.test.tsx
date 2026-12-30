// @vitest-environment happy-dom
// Branch sync in the browser (docs/specs/branch-sync.md 7), on verbs faked here: what the form
// sends and pins, what each state of a problem offers, and when a row is marked.

import type { HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { DEFAULT_SETTING, NEVER, type Problem, type SyncProject } from "../contract.ts";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  projects: [] as unknown[],
  options: {} as Record<string, unknown>,
  fail: {} as Record<string, string>,
  answer: undefined as unknown,
  opened: [] as unknown[],
  listeners: new Set<(e: HubEvent) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (hub.fail[name]) throw new Error(hub.fail[name]);
      if (name === "sync.status") return { projects: hub.projects };
      if (name === "sync.options") {
        return input.remote ? { ...hub.options, pin: `pin-${input.remote}` } : hub.options;
      }
      return { project: hub.answer ?? hub.projects[0] };
    },
    openSettings: (...args: unknown[]) => void hub.opened.push(args),
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { ProjectSync } = await import("./ProjectSync.tsx");
const { SyncBadge } = await import("./SyncBadge.tsx");
const { syncKind } = await import("./needs-you.tsx");
const { default: ui } = await import("./index.tsx");
const { syncStore } = await import("./data.ts");

const line = (key: string, value: string) => ({ key, value, hidden: false });
const URL_LINE = line("remote.origin.url", "https://example.invalid/acme.git");

const sync = (over: {
  setting?: Partial<SyncProject["setting"]>;
  status?: Partial<SyncProject["status"]>;
  problem?: Partial<Problem>;
}): SyncProject => ({
  id: "p1",
  name: "acme",
  setting: {
    ...DEFAULT_SETTING,
    on: true,
    remote: "origin",
    branch: "main",
    connection: [URL_LINE],
    ...over.setting,
  },
  status: { ...NEVER, state: "ok", note: "Up to date with origin/main", ...over.status },
  problem: over.problem
    ? {
        projectId: "p1",
        key: "k1",
        kind: "conflict",
        message: "A local commit conflicts",
        files: [],
        count: 0,
        since: "2026-12-16T09:00:00Z",
        state: "asking",
        session: null,
        skipped: [],
        note: null,
        ...over.problem,
      }
    : null,
});

const sent = (name: string) => hub.calls.filter((c) => c.name === name).map((c) => c.input);
const tell = (project: SyncProject) =>
  act(async () => {
    for (const l of hub.listeners) l({ type: "sync.status", project });
    syncStore.flush();
  });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const openPart = async () => {
  render(<ProjectSync project="p1" />);
  await screen.findByLabelText("Keep the branch up to date");
};

beforeEach(() => {
  hub.calls = [];
  hub.projects = [];
  hub.fail = {};
  hub.answer = undefined;
  hub.opened = [];
  hub.options = {
    repo: true,
    remotes: [
      { name: "origin", url: "https://example.invalid/acme.git" },
      { name: "fork", url: "https://example.invalid/fork.git" },
    ],
    branches: ["main", "next"],
    remote: "origin",
    branch: "main",
    connection: [URL_LINE],
    pin: "pin-picked",
  };
});
afterEach(cleanup);

describe("the settings part", () => {
  it("switches sync on with what it picked, pinned to the connection it showed", async () => {
    await openPart();
    expect(button("Save").disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Keep the branch up to date"));
    fireEvent.click(button("Save"));
    await waitFor(() =>
      expect(sent("sync.setSetting")).toEqual([
        { projectId: "p1", on: true, remote: "origin", branch: "main", expectPin: "pin-picked" },
      ]),
    );
  });

  it("takes a proposal's values, reads their remote's connection and pins that one", async () => {
    hub.projects = [sync({})];
    await openPart();
    const editor = ui.proposalEditors!.find((e) => e.verb === "sync.setSetting")!;
    act(() => editor.open({ projectId: "p1", remote: "fork", everyMinutes: 60, branch: null }));
    await screen.findByText("Filled in from a setting proposal.");
    await waitFor(() => expect(button("Save").disabled).toBe(false));
    fireEvent.click(button("Save"));
    await waitFor(() =>
      expect(sent("sync.setSetting")).toEqual([
        { projectId: "p1", remote: "fork", everyMinutes: 60, expectPin: "pin-fork" },
      ]),
    );
  });

  it("shows what changed in how the repo connects, to accept as it is", async () => {
    const blocker = {
      kind: "connection" as const,
      message: "changed",
      files: [],
      count: 0,
      reason: null,
      since: "2026-12-16T09:00:00Z",
    };
    hub.projects = [
      sync({ status: { state: "blocked", blocker }, problem: { kind: "connection" } }),
    ];
    hub.options.connection = [
      line("remote.origin.url", "https://example.invalid/other.git"),
      line("core.sshcommand", "/tmp/x.sh"),
    ];
    await openPart();
    // Trying again can't help before it is accepted.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getAllByRole("list", { name: "Git config" })[0]!.textContent).toBe(
      "Was: remote.origin.url = https://example.invalid/acme.git" +
        "Now: remote.origin.url = https://example.invalid/other.git" +
        "Now: core.sshcommand = /tmp/x.sh",
    );
    fireEvent.click(button("Accept the change"));
    await waitFor(() =>
      expect(sent("sync.setSetting")).toEqual([{ projectId: "p1", expectPin: "pin-origin" }]),
    );
  });

  it("can be switched off when the folder can't be read", async () => {
    hub.projects = [sync({})];
    hub.fail["sync.options"] = "not a git work tree";
    render(<ProjectSync project="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Switch off" }));
    await waitFor(() => expect(sent("sync.setSetting")).toEqual([{ projectId: "p1", on: false }]));
  });

  it.each([
    ["No git repo", { repo: false, remotes: [] }],
    ["No remote to sync with", { remotes: [] }],
  ])("says %s instead of a form", async (title, options) => {
    Object.assign(hub.options, options);
    render(<ProjectSync project="p1" />);
    await screen.findByText(title);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("keeps what is being edited while syncs come in", async () => {
    hub.projects = [sync({})];
    await openPart();
    fireEvent.click(screen.getByLabelText("Rebase local commits when that is clean"));
    await tell(sync({ status: { note: "Took in 1 commit from origin/main" } }));
    expect(screen.getByRole("status").textContent).toBe("Took in 1 commit from origin/main");
    expect(
      screen.getByLabelText("Rebase local commits when that is clean").getAttribute("aria-checked"),
    ).toBe("false");
  });
});

describe("the card in Needs you", () => {
  const onAnswering = vi.fn();
  const onFailed = vi.fn();
  const onOpen = vi.fn();
  let end = () => {};
  const show = async (project: SyncProject) => {
    hub.projects = [project];
    end = syncKind.subscribe(() => {});
    await waitFor(() => expect(syncStore.getState().items.size).toBe(1));
    render(<syncKind.Card id="p1" gone={null} {...{ onAnswering, onFailed, onOpen }} />);
  };
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => end());

  it("is there only while the problem waits for the person", async () => {
    await show(sync({ problem: {} }));
    expect(syncKind.read()).toEqual([{ id: "p1", since: "2026-12-16T09:00:00Z" }]);
    await tell(sync({ problem: { state: "looking", session: "s1" } }));
    expect(syncKind.read()).toEqual([]);
    expect(syncKind.gone!("p1")).toBe("answered");
    await tell(sync({}));
    expect(syncKind.gone!("p1")).toBe("withdrawn");
  });

  it("answers for the problem it shows", async () => {
    await show(sync({ problem: { files: ["a.txt"], count: 60 } }));
    expect(screen.getByRole("list", { name: "Files" }).textContent).toBe("a.txtand 59 more");
    fireEvent.click(button("Skip"));
    await waitFor(() => expect(sent("sync.skip")).toEqual([{ projectId: "p1", key: "k1" }]));
    expect(onAnswering).toHaveBeenCalledWith("left");
    fireEvent.click(button("Look into it"));
    await waitFor(() => expect(sent("sync.investigate")).toEqual([{ projectId: "p1", key: "k1" }]));
  });

  it("says when trying again didn't help, and when an answer failed", async () => {
    await show(sync({ status: { state: "blocked" }, problem: {} }));
    fireEvent.click(button("Try again"));
    await screen.findByText("It still can't sync.");
    await waitFor(() => expect(document.activeElement).toBe(button("Try again")));
    hub.fail["sync.skip"] = "something else blocks the sync now";
    fireEvent.click(button("Skip"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Something else blocks the sync now.",
    );
    expect(onFailed).toHaveBeenCalledTimes(2);
  });

  it("leads to the session that looked, or to the settings where no session can help", async () => {
    await show(sync({ problem: { session: "s1" } }));
    fireEvent.click(button("Open session"));
    expect(onOpen).toHaveBeenCalledWith({ kind: "session", params: { id: "s1" } });
    expect(screen.queryByRole("button", { name: "Look into it" })).toBeNull();
    // Its session was about something else.
    await tell(sync({ problem: { kind: "connection", session: "s1" } }));
    fireEvent.click(button("Open settings"));
    expect(hub.opened).toHaveLength(1);
  });
});

it("marks a project's row only while sync is on and there is something to say", async () => {
  hub.projects = [sync({ status: { ahead: 3, behind: 0 } })];
  const { container } = render(<SyncBadge id="p1" />);
  await waitFor(() => expect(syncStore.getState().items.size).toBe(1));
  expect(container.textContent).toBe("");
  await tell(sync({ status: { ahead: 3, behind: 2, note: "Waiting for a session" } }));
  expect(
    button(
      "Branch sync of acme: main is 2 commits behind origin, with 3 local commits. Waiting for a session",
    ),
  ).toBeTruthy();
  await tell(sync({ problem: { kind: "signIn", message: "git can't sign in" } }));
  expect(button("Branch sync of acme: git can't sign in")).toBeTruthy();
  await tell(sync({ setting: { on: false }, status: { behind: 2 } }));
  expect(container.textContent).toBe("");
});
