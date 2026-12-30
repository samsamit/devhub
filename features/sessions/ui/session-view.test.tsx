// @vitest-environment happy-dom
// The session view's wiring: a transcript load keeps text streamed while it
// was in flight, waiting subsessions show over their ancestor, and a waiting
// session can be stopped.

import { fromItems, layoutStore, type HubEvent } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "../chat.ts";
import { sessionsStore, startSession, useSessionsList, useTranscript } from "./data.ts";
import {
  SessionComposer,
  SessionInfo,
  SessionView,
  SubagentControls,
  continuationLabel,
} from "./SessionView.tsx";
import { WaitingSubsessions } from "./WaitingSubsessions.tsx";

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
  layoutStore.closeView("center");
  layoutStore.closeView("right");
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
  status: "running",
  model: null,
  effort: null,
  permissionMode: "default",
  groupId: null,
  context: null,
  createdAt: "2026-11-18T10:00:00.000Z",
  updatedAt: "2026-11-18T10:00:00.000Z",
  ...over,
});

describe("useTranscript", () => {
  it("keeps deltas that arrived while the transcript was loading", async () => {
    let answer!: (value: unknown) => void;
    hub.verbs.set("sessions.transcript", () => new Promise((resolve) => (answer = resolve)));
    const { result } = renderHook(() => useTranscript("s1"));

    // Streamed text lands (and flushes) before the load answers with an older copy.
    const delta: HubEvent = { type: "sessions.delta", sessionId: "s1", itemId: "a1", text: "lo" };
    hub.onEvent?.(delta);
    result.current.store.flush();
    const reply: ChatItem = { id: "a1", at: "t", kind: "assistant", text: "Hel", streaming: true };
    await act(async () => answer({ session: session("s1"), items: [reply] }));

    expect(result.current.load.state).toBe("ready");
    expect(result.current.store.getState().items.get("a1")).toMatchObject({ text: "Hello" });
  });
});

describe("a session deleted elsewhere", () => {
  it("closes the panes showing it, as a deletion in this tab does", () => {
    hub.verbs.set("sessions.transcript", () => new Promise(() => {}));
    sessionsStore.reset(fromItems([session("gone"), session("kept")], (s) => s.id));
    renderHook(() => useTranscript("gone"));
    layoutStore.openView({ kind: "note", params: {} }, "center");
    layoutStore.openView({ kind: "session", params: { id: "gone" } }, "center");
    layoutStore.openView({ kind: "session", params: { id: "kept" } }, "right");
    act(() => hub.onEvent?.({ type: "sessions.removed", id: "gone" }));
    expect(layoutStore.getState().views.center).toBeNull();
    // Back leads past it.
    expect(layoutStore.getSteps("center").back[0]?.view.kind).toBe("note");
    expect(layoutStore.getState().views.right).toEqual({ kind: "session", params: { id: "kept" } });
    sessionsStore.flush();
    expect(sessionsStore.getState().items.has("gone")).toBe(false);
  });
});

describe("a session deleted or never in dev-hub", () => {
  it("says so, with Close and a way to the session list", async () => {
    hub.verbs.set("sessions.transcript", async () => {
      throw new Error('there is no session with id "nope"');
    });
    hub.verbs.set("sessions.list", async () => ({ sessions: [] }));
    hub.verbs.set("projects.list", async () => ({ projects: [] }));
    hub.verbs.set("sessions.listGroups", async () => ({ groups: [] }));
    sessionsStore.reset(fromItems([] as SessionSummary[], (s) => s.id));
    layoutStore.openView({ kind: "session", params: { id: "nope" } }, "right");
    render(
      <TooltipProvider>
        <SessionView params={{ id: "nope" }} pane="right" />
      </TooltipProvider>,
    );
    expect(await screen.findByText("This session was deleted")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show sessions" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(layoutStore.getState().views.right).toBeNull();
  });
});

describe("an archived session", () => {
  it("opens, not as deleted: the list holds every session, archived ones too", async () => {
    const archived = session("old", { status: "stopped", archivedAt: "2026-12-01T00:00:00.000Z" });
    hub.verbs.set("sessions.list", async () => ({ sessions: [archived] }));
    hub.verbs.set("projects.list", async () => ({ projects: [] }));
    hub.verbs.set("sessions.listGroups", async () => ({ groups: [] }));
    sessionsStore.reset(fromItems([] as SessionSummary[], (s) => s.id));
    const { unmount } = renderHook(() => useSessionsList());
    // In the store, so its view finds it and doesn't say "deleted".
    await vi.waitFor(() =>
      expect(sessionsStore.getState().items.get("old")?.archivedAt).toBeTruthy(),
    );
    unmount();
  });
});

describe("a subagent's row in its parent's transcript", () => {
  const sub = (over: Partial<SessionSummary> = {}) =>
    session("sub", { parentId: "root", kind: "subagent", agentId: "agent-1", ...over });

  it("stops only that subagent and shows it stopped as the host pushes it", async () => {
    const stop = vi.fn(async () => ({
      session: sub({ status: "stopped", updatedAt: "2026-11-18T10:00:01.000Z" }),
    }));
    hub.verbs.set("sessions.stop", stop);
    sessionsStore.reset(fromItems([session("root"), sub()], (s) => s.id));
    render(<SubagentControls id="sub" name="Find callers" />);
    fireEvent.click(screen.getByRole("button", { name: "Stop subagent: Find callers" }));
    expect(stop).toHaveBeenCalledWith({ id: "sub" });
    expect(await screen.findByText("Stopped")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Stop subagent/ })).toBeNull();
    expect(sessionsStore.getState().items.get("root")?.status).toBe("running");
  });

  it("follows the subagent's own item: stopped by Claude Code, or done", () => {
    sessionsStore.reset(fromItems([session("root"), sub()], (s) => s.id));
    const { container } = render(<SubagentControls id="sub" name="Find callers" />);
    act(() => {
      hub.onEvent?.({
        type: "sessions.upserted",
        session: sub({ status: "stopped", updatedAt: "2026-11-18T10:00:02.000Z" }),
      });
      sessionsStore.flush();
    });
    expect(screen.getByText("Stopped")).toBeTruthy();
    act(() => {
      hub.onEvent?.({
        type: "sessions.upserted",
        session: sub({ status: "idle", updatedAt: "2026-11-18T10:00:03.000Z" }),
      });
      sessionsStore.flush();
    });
    expect(container.textContent).toBe("");
  });

  it("shows why a stop failed", async () => {
    hub.verbs.set("sessions.stop", async () => {
      throw new Error("this subagent can't be stopped on its own");
    });
    sessionsStore.reset(fromItems([session("root"), sub()], (s) => s.id));
    render(<SubagentControls id="sub" name="Find callers" />);
    fireEvent.click(screen.getByRole("button", { name: "Stop subagent: Find callers" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/can't be stopped on its own/);
  });
});

describe("WaitingSubsessions", () => {
  it("lists waiting subsessions and opens one in the other pane", () => {
    sessionsStore.reset(
      fromItems(
        [
          session("root", { status: "waiting" }),
          session("sub", {
            parentId: "root",
            kind: "subagent",
            agentType: "Explore",
            status: "waiting",
            title: "Find callers",
          }),
        ],
        (s) => s.id,
      ),
    );
    render(<WaitingSubsessions id="root" pane="center" />);
    expect(screen.getByText("A subsession needs you")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Find callers" }));
    expect(layoutStore.getState().views.right).toEqual({ kind: "session", params: { id: "sub" } });
  });

  it("shows nothing when no subsession waits", () => {
    sessionsStore.reset(fromItems([session("root")], (s) => s.id));
    const { container } = render(<WaitingSubsessions id="root" pane="center" />);
    expect(container.textContent).toBe("");
  });
});

describe("SessionComposer", () => {
  it("shows the context meter beside Send, and the top bar doesn't", () => {
    hub.verbs.set("sessions.list", async () => ({ sessions: [] }));
    hub.verbs.set("projects.list", async () => ({ projects: [] }));
    hub.verbs.set("sessions.listGroups", async () => ({ groups: [] }));
    const s = session("root", {
      status: "idle",
      context: { usedTokens: 66_000, maxTokens: 200_000 },
    });
    render(
      <TooltipProvider>
        <SessionInfo session={s} />
        <SessionComposer session={s} asking={false} act={vi.fn()} />
      </TooltipProvider>,
    );
    const meters = screen.getAllByRole("button", { name: "Context 33% used" });
    expect(meters).toHaveLength(1);
    expect(meters[0]!.nextElementSibling?.getAttribute("aria-label")).toBe("Send");
  });

  it("shows its estimated cost once it has one, and tokens and cost by kind on a click (T-102)", async () => {
    hub.verbs.set("sessions.list", async () => ({ sessions: [] }));
    hub.verbs.set("projects.list", async () => ({ projects: [] }));
    hub.verbs.set("sessions.listGroups", async () => ({ groups: [] }));
    let reads = 0;
    hub.verbs.set("sessions.tokenUse", async () => {
      reads += 1;
      return {
        use: {
          costUsd: 1.5,
          kinds: {
            input: { tokens: 12, costUsd: 0 },
            output: { tokens: 20_000, costUsd: 0.4 },
            cacheRead: { tokens: 900_000, costUsd: 0.18 },
            cacheWrite: { tokens: 115_000, costUsd: 0.92 },
          },
          firstCallTokens: 41_000,
          expiredRewrites: { count: 2, tokens: 300_000, costUsd: 0.6 },
        },
      };
    });
    render(
      <TooltipProvider>
        <SessionInfo session={session("new", { status: "idle" })} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole("button", { name: /Estimated cost/ })).toBeNull();
    cleanup();
    const info = (cost: number) => (
      <TooltipProvider>
        <SessionInfo session={session("s", { status: "idle", estimatedCostUsd: cost })} />
      </TooltipProvider>
    );
    const view = render(info(1.5));
    fireEvent.click(screen.getByRole("button", { name: /^Estimated cost \$1\.50/ }));
    expect(await screen.findByText("Cache writes")).toBeTruthy();
    expect(screen.getByText("41k tokens")).toBeTruthy();
    expect(screen.getByText("2 · 300k · $0.60")).toBeTruthy();
    expect(screen.getByText(/proportions, not a bill/)).toBeTruthy();
    // A turn ends while it is open: its figures are read again.
    expect(reads).toBe(1);
    view.rerender(info(2));
    await vi.waitFor(() => expect(reads).toBe(2));
  });

  it("shows the brief a session launched with, read-only, and nothing for one without (T-63)", async () => {
    hub.verbs.set("sessions.list", async () => ({ sessions: [] }));
    hub.verbs.set("projects.list", async () => ({ projects: [] }));
    hub.verbs.set("sessions.listGroups", async () => ({ groups: [] }));
    const asked: unknown[] = [];
    hub.verbs.set("sessions.brief", async (input) => {
      asked.push(input);
      return {
        brief: {
          text: "# dev-hub session brief\n\n## Ticket\n- key: T-1",
          at: "2026-12-14T10:00:00Z",
        },
      };
    });
    render(
      <TooltipProvider>
        <SessionInfo session={session("plain", { status: "idle" })} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole("button", { name: "Brief" })).toBeNull();
    cleanup();
    render(
      <TooltipProvider>
        <SessionInfo
          session={session("root", { status: "idle", briefAt: "2026-12-14T10:00:00Z" })}
        />
      </TooltipProvider>,
    );
    expect(asked).toEqual([]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Brief" })));
    expect(asked).toEqual([{ id: "root" }]);
    expect(await screen.findByText(/- key: T-1/)).toBeTruthy();
    expect(screen.getByText(/agents can.t change it/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy the brief" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("offers Stop while the session waits, and says where the request is", () => {
    const run = vi.fn();
    render(
      <TooltipProvider>
        <SessionComposer
          session={session("root", { status: "waiting" })}
          asking={false}
          act={run}
        />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop session" }));
    expect(run).toHaveBeenCalled();
    expect(screen.getByLabelText("Message").getAttribute("placeholder")).toMatch(
      /subsession needs your answer/,
    );
  });

  it("offers Stop for an idle session whose claude process still runs, and not without one", () => {
    const run = vi.fn();
    const shown = (over: Partial<SessionSummary>) => {
      cleanup();
      render(
        <TooltipProvider>
          <SessionComposer session={session("root", over)} asking={false} act={run} />
        </TooltipProvider>,
      );
      return screen.queryByRole("button", { name: "Stop session" });
    };
    const stop = shown({ status: "idle", live: true });
    expect(stop).toBeTruthy();
    fireEvent.click(stop!);
    expect(run).toHaveBeenCalledTimes(1);
    expect(shown({ status: "error", live: true })).toBeTruthy();
    expect(shown({ status: "idle", live: false })).toBeNull();
    expect(shown({ status: "stopped", live: false })).toBeNull();
  });

  it("offers a permission mode only to a session with tools of its own", () => {
    const shown = (over: Partial<SessionSummary>) => {
      cleanup();
      render(
        <TooltipProvider>
          <SessionComposer
            session={session("root", { status: "idle", ...over })}
            asking={false}
            act={vi.fn()}
          />
        </TooltipProvider>,
      );
      return screen.queryByLabelText("Permission mode") !== null;
    };
    expect(shown({})).toBe(true);
    expect(shown({ hubToolsOnly: true })).toBe(false);
    expect(shown({ hubToolsOnly: true, permissionMode: "plan" })).toBe(true);
  });
});

describe("jumping in to a subagent", () => {
  const sub = (over: Partial<SessionSummary> = {}) =>
    session("sub", {
      parentId: "root",
      kind: "subagent",
      agentType: "general-purpose",
      agentId: "agent-1",
      continuation: "resume",
      status: "idle",
      title: "Find callers",
      ...over,
    });

  it("labels the mode before the user writes", () => {
    expect(continuationLabel(sub()).title).toBe("Continue general-purpose");
    expect(continuationLabel(sub({ continuation: "fork", status: "stopped" }))).toMatchObject({
      title: "Continue with its history",
      detail: expect.stringMatching(/can't resume a stopped subagent/),
    });
  });

  it("starts a session in default before switching it to a mode sessions.start can't take", async () => {
    const asked: unknown[] = [];
    hub.verbs.set("sessions.start", async (input: unknown) => {
      asked.push(input);
      return { session: session("new") };
    });
    hub.verbs.set("sessions.setPermissionMode", async () => ({ session: session("new") }));
    await startSession("p1", "Hi", { permissionMode: "acceptEdits" });
    // Never the user's start mode (perhaps auto) in between.
    expect(asked).toEqual([expect.objectContaining({ permissionMode: "default" })]);
    await startSession("p1", "Hi", {});
    expect(asked[1]).not.toHaveProperty("permissionMode");
  });

  it("opens a started session even when its permission mode can't be set, with the error", async () => {
    hub.verbs.set("sessions.start", async () => ({ session: session("new") }));
    hub.verbs.set("sessions.setPermissionMode", async () => {
      throw new Error("mode refused");
    });
    hub.verbs.set("sessions.transcript", async () => ({ session: session("new"), items: [] }));
    const started = await startSession("p1", "Hi", { permissionMode: "acceptEdits" });
    expect(started.id).toBe("new");

    render(
      <TooltipProvider>
        <SessionView params={{ id: "new" }} pane="center" />
      </TooltipProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Couldn't switch to Accept edits: mode refused/,
    );
  });

  it("turns the composer on in the same view and sends to the subagent itself", async () => {
    const items: ChatItem[] = [
      { id: "u1", at: "t", kind: "user", text: "Find the callers", attachments: [] },
      { id: "a1", at: "t", kind: "assistant", text: "Found 3", streaming: false },
    ];
    hub.verbs.set("sessions.transcript", async () => ({ session: sub(), items }));
    hub.verbs.set("sessions.list", async () => ({ sessions: [sub()] }));
    hub.verbs.set("projects.list", async () => ({ projects: [] }));
    const send = vi.fn(async () => ({ session: sub({ status: "running" }) }));
    hub.verbs.set("sessions.send", send);
    sessionsStore.reset(fromItems([session("root"), sub()], (s) => s.id));

    render(
      <TooltipProvider>
        <SessionView params={{ id: "sub" }} pane="right" />
      </TooltipProvider>,
    );
    expect(await screen.findByText("Continue general-purpose")).toBeTruthy();
    expect(screen.queryByLabelText("Message")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Jump in" }));
    const box = screen.getByLabelText("Message");
    fireEvent.change(box, { target: { value: "Check tests too" } });
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    expect(send).toHaveBeenCalledWith({ id: "sub", text: "Check tests too" });
    expect(layoutStore.getState().views.right).toBeNull();
  });
});
