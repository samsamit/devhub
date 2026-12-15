// @vitest-environment happy-dom
// Needs you's card for a workspace only uncommitted changes keep (workspace-cleanup-ask.md 2.6),
// on verbs faked here: what it shows, what its two buttons send, and how a refusal reads.

import type { HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Ask } from "../contract.ts";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  asks: [] as unknown[],
  refuse: null as string | null,
  onDisk: "seen",
  reading: Promise.resolve() as Promise<void>,
  count: 2,
  asksRead: null as Promise<void> | null,
  listeners: new Set<(e: HubEvent) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb: async (name: string, input: any) => {
    hub.calls.push({ name, input });
    if (name === "workspaces.asks") {
      const asks = hub.asks;
      await hub.asksRead;
      return { projects: [{ id: "p1", name: "acme", asks }] };
    }
    if (name === "projects.list") return { projects: [{ id: "p1", name: "acme" }] };
    if (name === "tickets.get") return { ticket: { title: "Export invoices" } };
    if (name === "workspaces.diff") {
      await hub.reading;
      return {
        files: [
          { path: "src/a.ts", status: " M", patch: "@@ -1 +1 @@\n-old line\n+new line\n" },
          { path: "link", status: "??", patch: null, note: "symlink to /etc/hosts" },
        ],
        truncated: false,
        count: hub.count,
        fingerprint: hub.onDisk,
      };
    }
    if (hub.refuse) throw new Error(hub.refuse);
    return {};
  },
  listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
    hub.listeners.add(l.onEvent);
    return () => hub.listeners.delete(l.onEvent);
  },
}));

const { asksKind } = await import("./needs-you.ts");
const { AskCard, changeWord } = await import("./AskCard.tsx");
const { looks, went } = await import("./asks.ts");

const ask = (over: Partial<Ask> = {}): Ask => ({
  workspaceId: "w1",
  projectId: "p1",
  ticketId: "t1",
  ticketKey: "ENG-1",
  path: "/work/acme/.worktrees/eng-1",
  branch: "eng-1-export",
  kind: "worktree",
  files: [
    { path: "src/a.ts", status: " M" },
    { path: "notes.md", status: "??" },
  ],
  count: 2,
  fingerprint: "seen",
  askedBy: "Clean up merged",
  requireMerged: true,
  forceSupported: true,
  askedAt: "2026-12-15T10:00:00.000Z",
  ...over,
});

const emit = (event: unknown) =>
  act(async () => {
    for (const l of hub.listeners) l(event as HubEvent);
    await new Promise((r) => setTimeout(r, 30));
  });
const sent = (name: string) => hub.calls.filter((c) => c.name === name).map((c) => c.input);

let off = () => {};
const card = async (a: Ask, gone: "answered" | null = null) => {
  hub.asks = [a];
  off = asksKind.subscribe(() => {});
  await waitFor(() => expect(asksKind.read()).toHaveLength(1));
  const onFailed = vi.fn();
  const drawn = render(
    <AskCard
      id={a.workspaceId}
      gone={gone}
      onAnswering={() => {}}
      onFailed={onFailed}
      onOpen={() => {}}
    />,
  );
  await screen.findByText("ENG-1 Export invoices");
  return { onFailed, unmount: drawn.unmount };
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

beforeEach(() => {
  hub.calls = [];
  hub.refuse = null;
  hub.onDisk = "seen";
  hub.count = 2;
  hub.reading = Promise.resolve();
  hub.asksRead = null;
  looks.clear();
  went.clear();
});
afterEach(() => {
  off();
  off = () => {};
  cleanup();
});

it("says what would be lost, and shows the changes when asked", async () => {
  await card(ask({ count: 60 }));
  expect(screen.getByText(/uncommitted changes in 60 files/)).toBeTruthy();
  expect(screen.getByText(/files git ignores/)).toBeTruthy();
  expect(screen.getByText("/work/acme/.worktrees/eng-1")).toBeTruthy();
  expect(screen.getByText("notes.md").closest("div")!.textContent).toContain("New");
  expect(screen.getByText("and 58 more")).toBeTruthy();
  expect(sent("workspaces.diff")).toEqual([]);

  fireEvent.click(button("Show the changes"));
  expect(await screen.findByLabelText("Changes to src/a.ts")).toBeTruthy();
  expect(screen.getByText("symlink to /etc/hosts")).toBeTruthy();
  expect(screen.queryByText(/some changes are left out/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Remove if clean" })).toBeNull();
});

it.each([
  [" M", "Changed"],
  [" D", "Deleted"],
  ["A ", "New"],
  ["??", "New"],
  ["UD", "Conflict"],
  ["DD", "Conflict"],
])("says git's %s as %s", (status, word) => {
  expect(changeWord(status)).toBe(word);
});

it("other changes open by themselves; Remove anyway waits for them and sends what is on screen", async () => {
  const { onFailed } = await card(ask());
  hub.refuse = "the changes differ from what you saw; look again";
  fireEvent.click(button("Remove anyway"));
  expect((await screen.findByRole("alert")).textContent).toContain("look again");
  expect(onFailed).toHaveBeenCalled();

  hub.refuse = null;
  // The folder changed once more since the ask.
  hub.onDisk = "newer";
  let read = () => {};
  hub.reading = new Promise((done) => (read = done));
  await emit({ type: "workspaces.ask", ask: ask({ fingerprint: "fresh" }) });
  expect((await screen.findByText(/different now/)).getAttribute("role")).toBe("status");
  expect(button("Remove anyway").disabled).toBe(true);
  read();
  expect(await screen.findByLabelText("Changes to src/a.ts")).toBeTruthy();
  // A second click of a double click lands on nothing.
  expect(button("Remove anyway").disabled).toBe(true);
  await waitFor(() => expect(button("Remove anyway").disabled).toBe(false), { timeout: 3_000 });
  fireEvent.click(button("Remove anyway"));
  await waitFor(() =>
    expect(sent("workspaces.removeAnyway").map((i) => i.fingerprint)).toEqual(["seen", "newer"]),
  );
});

it("changes not seen yet stay so when the card is left and drawn again", async () => {
  const { unmount } = await card(ask());
  hub.reading = new Promise(() => {});
  await emit({ type: "workspaces.ask", ask: ask({ fingerprint: "fresh" }) });
  unmount();
  off();
  await card(ask({ fingerprint: "fresh" }));
  expect(screen.getByText(/different now/)).toBeTruthy();
  expect(button("Remove anyway").disabled).toBe(true);
});

it("a refusal reads open changes again, so a passing file can't wedge the card", async () => {
  await card(ask());
  hub.onDisk = "with a swap file";
  fireEvent.click(button("Show the changes"));
  expect(await screen.findByText(/different now/)).toBeTruthy();
  hub.onDisk = "seen";
  hub.refuse = "the changes differ from what you saw; look again";
  fireEvent.click(button("Remove anyway"));
  await screen.findByRole("alert");
  hub.refuse = null;
  await waitFor(() => expect(button("Remove anyway").disabled).toBe(false), { timeout: 3_000 });
  fireEvent.click(button("Remove anyway"));
  await waitFor(() =>
    expect(sent("workspaces.removeAnyway").map((i) => i.fingerprint)).toEqual([
      "with a swap file",
      "seen",
    ]),
  );
});

it("changes too many to pin are never removed from here", async () => {
  await card(ask());
  hub.onDisk = "";
  hub.count = 6_000;
  fireEvent.click(button("Show the changes"));
  expect(await screen.findByText(/some changes are left out/)).toBeTruthy();
  await waitFor(() => expect(button("Remove anyway").disabled).toBe(true));
});

it("a command that can't discard: Remove anyway says why; Remove if clean never discards", async () => {
  await card(ask({ kind: "custom", forceSupported: false }));
  expect(button("Remove anyway").disabled).toBe(true);
  expect(screen.getByText(/workspace command can't discard/)).toBeTruthy();
  hub.refuse = "it has uncommitted changes";
  fireEvent.click(button("Remove if clean"));
  expect((await screen.findByRole("alert")).textContent).toContain("uncommitted changes");
  // The plain removal, which refuses changes whatever the command has learnt since.
  expect(sent("workspaces.remove")).toEqual([
    { projectId: "p1", workspaceId: "w1", requireMerged: true },
  ]);
  expect(sent("workspaces.removeAnyway")).toEqual([]);
  hub.refuse = null;
  fireEvent.click(button("Keep"));
  await waitFor(() =>
    expect(sent("workspaces.keep")).toEqual([{ projectId: "p1", workspaceId: "w1" }]),
  );
});

it("an ask that goes while the list is being read doesn't come back with it", async () => {
  let answer = () => {};
  hub.asksRead = new Promise((done) => (answer = done));
  hub.asks = [ask()];
  off = asksKind.subscribe(() => {});
  await emit({ type: "workspaces.askGone", projectId: "p1", workspaceId: "w1", how: "answered" });
  hub.asks = [];
  answer();
  await waitFor(() => expect(sent("workspaces.asks")).toHaveLength(2));
  await act(() => new Promise((done) => setTimeout(done, 30)));
  expect(asksKind.read()).toEqual([]);
});

it("an ask that went leaves the list and says how; its card is out of use", async () => {
  await card(ask(), "answered");
  expect(button("Keep").disabled).toBe(true);
  expect(button("Remove anyway").disabled).toBe(true);
  await emit({
    type: "workspaces.askGone",
    projectId: "p1",
    workspaceId: "w1",
    how: "withdrawn",
  });
  expect(asksKind.read()).toEqual([]);
  expect(asksKind.gone!("w1")).toBe("withdrawn");
  // The card leaves as it was.
  expect(screen.getByText("ENG-1 Export invoices")).toBeTruthy();
});
