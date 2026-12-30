// @vitest-environment happy-dom
// A room's row in the sidebar (T-43): right-click and its "…" open the same
// menu (Open, Open on the right, Stop while it runs unstopped, Resume while paused, other features' entries,
// Close room… last while it runs), and its actions call rooms' verbs.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Room } from "../contract.ts";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: Record<string, unknown> }[],
  opened: [] as unknown[][],
  refuse: undefined as string | undefined,
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    openView: (...args: unknown[]) => hub.opened.push(args),
    callVerb: async (name: string, input: Record<string, unknown>) => {
      hub.calls.push({ name, input });
      if (hub.refuse) throw new Error(hub.refuse);
      return { room: room("r1") };
    },
    listenToHub: () => () => {},
  };
});

const { fromItems, setItemActions } = await import("@dev-hub/core/client");
const { TooltipProvider } = await import("@dev-hub/core/ui");
const { default: ui } = await import("./index.tsx");
const { memberSessions, roomsStore } = await import("./data.ts");

function room(id: string, over: Partial<Room> = {}): Room {
  return {
    id,
    projectId: "p1",
    title: "Views review",
    goal: "",
    status: "open",
    proposedBy: "user",
    sincePerson: 0,
    lastForYou: null,
    members: [],
    createdAt: "2026-11-30T10:00:00Z",
    updatedAt: "2026-11-30T10:00:00Z",
    ...over,
  };
}

const Row = ui.sidebarTree!.rows!.find((r) => r.kind === "room")!.Row;
const Background = () => (
  <>
    {ui.background?.map((B, i) => (
      <B key={i} />
    ))}
  </>
);

function draw(over: Partial<Room> = {}) {
  act(() => roomsStore.reset(fromItems([room("r1", over)], (r) => r.id)));
  render(
    <TooltipProvider>
      <Row id="r1" count={0}>
        {null}
      </Row>
      <Background />
    </TooltipProvider>,
  );
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });

async function openMenu() {
  const more = await screen.findByRole("button", { name: "Actions for Views review" });
  fireEvent.pointerDown(more, { button: 0, ctrlKey: false, pointerType: "mouse" });
  return screen.findByRole("menu");
}

const labels = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((el) => el.textContent);

beforeEach(() => {
  hub.calls = [];
  hub.opened = [];
  hub.refuse = undefined;
  act(() => setItemActions(new Map()));
});
afterEach(cleanup);

it("offers an open room's actions behind its … button, Close room… last", async () => {
  draw();
  const menu = await openMenu();
  expect(labels(menu)).toEqual(["Open", "Open on the right", "Stop", "Close room…"]);
  expect(within(menu).getByRole("menuitem", { name: "Close room…" }).dataset.variant).toBe(
    "destructive",
  );
});

it("opens the same menu on right-click", async () => {
  draw();
  fireEvent.contextMenu(screen.getByRole("button", { name: /^Views review/ }));
  expect(labels(await screen.findByRole("menu"))).toEqual([
    "Open",
    "Open on the right",
    "Stop",
    "Close room…",
  ]);
});

it("offers Resume on a paused room, no Stop once stopped, and neither on a closed room or a proposal", async () => {
  draw({ status: "paused" });
  expect(labels(await openMenu())).toEqual([
    "Open",
    "Open on the right",
    "Stop",
    "Resume",
    "Close room…",
  ]);
  cleanup();
  draw({ status: "paused", stoppedAt: "2026-12-21T10:00:00Z" });
  expect(labels(await openMenu())).toEqual(["Open", "Open on the right", "Resume", "Close room…"]);
  cleanup();
  draw({ status: "closed" });
  expect(labels(await openMenu())).toEqual(["Open", "Open on the right"]);
  cleanup();
  draw({ status: "proposed" });
  expect(labels(await openMenu())).toEqual(["Open", "Open on the right"]);
});

it("puts other features' entries for a room before Close room…", async () => {
  act(() =>
    setItemActions(
      new Map([
        [
          "room",
          [
            {
              on: "room",
              actions: (id: string) => [
                { type: "item" as const, label: `Link ${id}`, onSelect: () => {} },
              ],
            },
          ],
        ],
      ]),
    ),
  );
  draw();
  expect(labels(await openMenu())).toEqual([
    "Open",
    "Open on the right",
    "Stop",
    "Link r1",
    "Close room…",
  ]);
});

it("lists the crew, the lead first, each with its state, opening its session on the right", async () => {
  act(() =>
    memberSessions.reset(
      fromItems(
        [
          { id: "s-lead", status: "idle", permissionMode: "default" },
          { id: "s1", status: "running", permissionMode: "default" },
          { id: "s2", status: "stopped", permissionMode: "default" },
          { id: "s3", status: "waiting", permissionMode: "default" },
        ],
        (x) => x.id,
      ),
    ),
  );
  draw({
    members: [
      {
        name: "back",
        role: "lib:qa",
        sessionId: "s3",
        candidate: null,
        removedAt: "2026-12-15T09:00:00Z",
      },
      { name: "builder", role: "lib:builder", sessionId: "s1", candidate: null },
      {
        name: "old",
        role: "lib:qa",
        sessionId: "s2",
        candidate: null,
        removedAt: "2026-12-15T09:00:00Z",
      },
      { name: "lead", role: "lead", sessionId: "s-lead", candidate: null },
    ],
  });
  const menu = await openMenu();
  expect(labels(menu)).toEqual(["Open", "Open on the right", "Stop", "Crew", "Close room…"]);
  const crew = within(menu).getByRole("menuitem", { name: "Crew" });
  crew.focus();
  fireEvent.keyDown(crew, { key: "ArrowRight" });
  const sub = (await screen.findAllByRole("menu")).at(-1)!;
  expect(
    within(sub)
      .getAllByRole("menuitem")
      .map((i) => i.textContent),
  ).toEqual(["Lead · Idle", "builder · Running", "back · left · Needs you"]);
  fireEvent.click(within(sub).getByRole("menuitem", { name: "builder · Running" }));
  expect(hub.opened).toEqual([[{ kind: "session", params: { id: "s1" } }, "right"]]);
});

it("opens the room in the center or on the right", async () => {
  draw();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Open" }));
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Open on the right" }));
  expect(hub.opened).toEqual([
    [{ kind: "room", params: { id: "r1" } }, "center"],
    [{ kind: "room", params: { id: "r1" } }, "right"],
  ]);
});

it("stops a room through rooms.stop and resumes it through rooms.resume", async () => {
  draw({ status: "paused" });
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Stop" }));
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Resume" }));
  await settle();
  const input = { projectId: "p1", roomId: "r1" };
  expect(hub.calls).toEqual([
    { name: "rooms.stop", input },
    { name: "rooms.resume", input },
  ]);
});

it("closes the room only after its confirmation, and shows a refusal there", async () => {
  draw();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Close room…" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(hub.calls).toEqual([]);
  hub.refuse = "the room is closed already";
  fireEvent.click(within(dialog).getByRole("button", { name: "Close room" }));
  await settle();
  expect(hub.calls.at(-1)).toEqual({
    name: "rooms.close",
    input: { projectId: "p1", roomId: "r1" },
  });
  expect(within(dialog).getByText(/closed already/)).toBeTruthy();
});

it("shows a refused resume in an alert", async () => {
  draw({ status: "paused" });
  hub.refuse = "the room is closed";
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Resume" }));
  await settle();
  const alert = await screen.findByRole("alertdialog");
  expect(within(alert).getByText("The room didn't change")).toBeTruthy();
  expect(within(alert).getByText(/the room is closed/i)).toBeTruthy();
});

it("opens Close room… again without the refusal of the last try", async () => {
  draw();
  hub.refuse = "the room is closed already";
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Close room…" }));
  let dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Close room" }));
  await settle();
  expect(within(dialog).getByText(/closed already/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await settle();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Close room…" }));
  dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).queryByText(/closed already/)).toBeNull();
});
