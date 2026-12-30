// @vitest-environment happy-dom
// The room's header: its state, goal, crew (each member's status, now and turns,
// add and remove) and "…" (docs/specs/room-one-chat.md 5.1).

import { createItemStore, fromItems, setControls, setMentions } from "@dev-hub/core/client";
import { Button } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Message, Room } from "../contract.ts";
import { memberActivity, memberSessions } from "./data.ts";
import { RoomHeader } from "./RoomHeader.tsx";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("../../../core/client/call-verb.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callVerb,
}));

const hub = vi.hoisted(() => ({ opened: [] as unknown[][] }));
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openView: (...args: unknown[]) => hub.opened.push(args),
}));

beforeEach(() => {
  hub.opened.length = 0;
  callVerb.mockImplementation(async (name: string) => {
    if (name === "rooms.settings") return { pauseAfter: 40 };
    if (name === "rooms.list") return { rooms: [] };
    return new Promise(() => {});
  });
  memberSessions.reset(
    fromItems(
      [
        { id: "s1", status: "idle", permissionMode: "default" },
        { id: "s2", status: "running", permissionMode: "acceptEdits" },
      ],
      (s) => s.id,
    ),
  );
  memberActivity.reset(
    fromItems([{ id: "s2", line: "Read policy.ts", at: "2026-12-11T09:00:00Z" }], (a) => a.id),
  );
});
afterEach(() => {
  cleanup();
  setControls(new Map());
});

const room = {
  id: "r1",
  projectId: "p1",
  title: "Plan",
  goal: "Ship the plan",
  status: "open",
  sincePerson: 3,
  members: [
    { name: "investigator", role: "dev-hub:code-investigator", sessionId: "s1" },
    { name: "planner", role: "dev-hub:feature-planner", sessionId: "s2" },
    { name: "critic", role: "dev-hub:plan-critic", sessionId: null },
    { name: "lead", role: "lead", sessionId: "s9" },
  ],
} as unknown as Room;

const msg = (seq: number, from: string, to: string): Message => ({
  id: `m${seq}`,
  roomId: "r1",
  seq,
  from,
  to,
  text: "x",
  recipients: to === "user" ? {} : { [to]: "delivered" },
  replyTo: null,
  createdAt: new Date().toISOString(),
});

const header = (
  of: Room = room,
  log: Message[] = [],
  onEverything: (on: boolean) => void = () => {},
) => {
  const store = createItemStore<Message>({ apply: (s) => s });
  store.reset(fromItems(log, (m) => m.id));
  render(
    <RoomHeader
      room={of}
      store={store}
      loaded
      everything={false}
      onEverything={onEverything}
      onMessage={() => {}}
    />,
  );
};
const crewPopover = async () => {
  fireEvent.click(screen.getByRole("button", { name: /^Crew/ }));
  return await screen.findByRole("dialog", { name: "Crew" });
};
const menu = (name: string) =>
  fireEvent.pointerDown(screen.getByRole("button", { name }), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });

it("shows the room's state in the row's words, and its goal on a click", async () => {
  header();
  expect(screen.getByRole("status").textContent).toBe("Working");
  expect(screen.queryByText("Ship the plan")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Goal" }));
  expect(await screen.findByText("Ship the plan")).toBeTruthy();
});

it("stops the room in one click; a stopped room reads Stopped and offers no Stop", async () => {
  header();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() =>
    expect(callVerb).toHaveBeenCalledWith("rooms.stop", { projectId: "p1", roomId: "r1" }),
  );
  cleanup();
  header({ ...room, status: "paused", stoppedAt: "2026-12-21T10:00:00Z" });
  expect(screen.getByRole("status").textContent).toBe("Stopped");
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
});

it("lists the crew, the lead first: each one's status, what it does now and its turns", async () => {
  header(room, [
    msg(1, "user", "investigator"),
    msg(2, "investigator", "user"),
    msg(3, "user", "planner"),
  ]);
  const crew = await crewPopover();
  const rows = [...crew.querySelectorAll("[data-member]")];
  expect(rows.map((r) => r.getAttribute("data-member"))).toEqual([
    "lead",
    "investigator",
    "planner",
    "critic",
  ]);
  // Nobody left: no Left section.
  expect(within(crew).queryByRole("button", { name: /^Left/ })).toBeNull();
  const row = (name: string) => crew.querySelector(`[data-member=${name}]`)!.textContent;
  expect(row("planner")).toContain("Running");
  expect(row("planner")).toContain("Read policy.ts");
  expect(row("planner")).toContain("1 turn");
  expect(row("planner")).toContain("acceptEdits mode: takes only your messages");
  expect(row("investigator")).toContain("posted just now to you");
  // No session yet: nothing to open.
  expect(within(crew).getByRole("button", { name: "critic" }).hasAttribute("disabled")).toBe(true);
  // Opening a member's session closes the list.
  fireEvent.click(within(crew).getByRole("button", { name: "planner" }));
  expect(hub.opened).toEqual([[{ kind: "session", params: { id: "s2" } }, "right"]]);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Crew" })).toBeNull());
});

it("offers the model of each one at work in the room, not of those who left or a closed room", async () => {
  setControls(
    new Map([
      ["session", { on: "session", Control: (p) => <span>{`${p.whose} runs ${p.id}`}</span> }],
    ]),
  );
  const left = { name: "old", role: "r", sessionId: "s3", removedAt: "2026-12-15T09:00:00Z" };
  const of = { ...room, members: [...room.members, left] } as Room;
  const offered = async () =>
    within(await crewPopover())
      .queryAllByText(/ runs /)
      .map((e) => e.textContent);
  header(of);
  // critic's session hasn't started.
  expect(await offered()).toEqual(["The lead runs s9", "investigator runs s1", "planner runs s2"]);
  cleanup();
  header({ ...of, status: "closed" });
  expect(await offered()).toEqual([]);
});

it("says a running member is working before its first tool call reaches the view", async () => {
  memberActivity.reset({ items: new Map(), ids: [] });
  header();
  expect((await crewPopover()).querySelector("[data-member=planner]")!.textContent).toContain(
    "working…",
  );
});

it("switches to everything said, shows the loop guard's count and closes the room in two steps", async () => {
  const everything = vi.fn();
  header(room, [], everything);
  menu("Room actions");
  expect((await screen.findByRole("menuitem", { name: /Loop guard/ })).textContent).toContain(
    "3 of 40 messages without you",
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Show everything" }));
  expect(everything).toHaveBeenCalledWith(true);
  menu("Room actions");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close room…" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Close this room?" });
  expect(callVerb).not.toHaveBeenCalledWith("rooms.close", expect.anything());
  fireEvent.click(within(confirm).getByRole("button", { name: "Close room" }));
  expect(callVerb).toHaveBeenCalledWith("rooms.close", { projectId: "p1", roomId: "r1" });
});

it("gives focus back to the button a dialog came from", async () => {
  header();
  fireEvent.click(within(await crewPopover()).getByRole("button", { name: "Add member" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: /Add/ })).getByRole("button", {
      name: "Cancel",
    }),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Crew/ })),
  );
  for (const [item, role] of [
    [/Loop guard/, "dialog"],
    ["Close room…", "alertdialog"],
  ] as const) {
    menu("Room actions");
    fireEvent.click(await screen.findByRole("menuitem", { name: item }));
    fireEvent.click(within(await screen.findByRole(role)).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Room actions" })),
    );
  }
});

const ROLE = {
  name: "dev-hub:builder",
  description: "Builds",
  systemPrompt: "replace",
  tools: null,
  disallowedTools: null,
  model: null,
  effort: null,
  ignored: [],
  problems: [],
  path: "/lib/builder.md",
};

it("adds a member: a hired role, a name made from it, its part (T-67)", async () => {
  callVerb.mockImplementation(async (name: string) => {
    if (name === "rooms.settings") return { pauseAfter: 40 };
    if (name === "rooms.roster") return { roles: [ROLE], candidates: [] };
    if (name === "rooms.addMember") return { room };
    return new Promise(() => {});
  });
  header();
  const panel = await crewPopover();
  fireEvent.click(within(panel).getByRole("button", { name: "Add member" }));
  const dialog = await screen.findByRole("dialog", { name: /Add/ });
  await waitFor(() =>
    expect((within(dialog).getByLabelText("Name in the room") as HTMLInputElement).value).toBe(
      "builder",
    ),
  );
  fireEvent.change(within(dialog).getByLabelText("Its part (optional)"), {
    target: { value: "Build the plan." },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Add member" }));
  await waitFor(() =>
    expect(callVerb).toHaveBeenCalledWith("rooms.addMember", {
      projectId: "p1",
      roomId: "r1",
      name: "builder",
      role: "dev-hub:builder",
      part: "Build the plan.",
    }),
  );
});

it("removes a member in two steps, and keeps those who left behind a closed Left", async () => {
  callVerb.mockImplementation(async (name: string) => {
    if (name === "rooms.settings") return { pauseAfter: 40 };
    if (name === "rooms.removeMember") return { room, stopped: true };
    return new Promise(() => {});
  });
  const withLeft = {
    ...room,
    members: [
      ...room.members,
      {
        name: "old",
        role: "dev-hub:builder",
        sessionId: "s8",
        removedAt: new Date().toISOString(),
      },
    ],
  } as Room;
  header(withLeft);
  const panel = await crewPopover();
  // Closed at first.
  const left = within(panel).getByRole("button", { name: "Left (1)" });
  expect(left.getAttribute("aria-expanded")).toBe("false");
  expect(panel.querySelector("[data-member=old]")).toBeNull();
  fireEvent.click(left);
  expect(panel.querySelector("[data-member=old]")!.textContent).toContain("left just now");
  const more = within(panel).getByRole("button", { name: "Actions for planner" });
  fireEvent.pointerDown(more, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove from the room…" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(callVerb).not.toHaveBeenCalledWith("rooms.removeMember", expect.anything());
  fireEvent.change(within(dialog).getByLabelText("Why (optional)"), {
    target: { value: "Its part is done." },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(callVerb).toHaveBeenCalledWith("rooms.removeMember", {
      projectId: "p1",
      roomId: "r1",
      name: "planner",
      reason: "Its part is done.",
    }),
  );
});

it.each([
  ["the lead", "lead", "open"],
  ["one who left", "old", "open"],
  ["a closed room's member", "planner", "closed"],
])("offers no Remove for %s, only the session", async (_, name, status) => {
  header({
    ...room,
    status,
    members: [
      ...room.members,
      { name: "old", role: "r", sessionId: "s8", removedAt: new Date().toISOString() },
    ],
  } as Room);
  const crew = await crewPopover();
  expect(within(crew).queryByRole("button", { name: "Add member" }) === null).toBe(
    status === "closed",
  );
  if (name === "old") fireEvent.click(within(crew).getByRole("button", { name: "Left (1)" }));
  menu(`Actions for ${name}`);
  expect(await screen.findByRole("menuitem", { name: "Open its session" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Remove from the room…" })).toBeNull();
});

it("lists a linked page in Results while the feature that has it runs, and closes for it", async () => {
  header(room, [msg(1, "user", "lead")]);
  expect(screen.queryByRole("button", { name: /^Results/ })).toBeNull();
  cleanup();
  header(room, [{ ...msg(1, "lead", "user"), text: "See [the plan](devhub:page/a)" }]);
  expect(screen.queryByRole("button", { name: /^Results/ })).toBeNull();
  const Chip = ({ target }: { target: string }) => <Button>Page {target}</Button>;
  act(() => setMentions([{ kind: "page", Chip }]));
  try {
    fireEvent.click(screen.getByRole("button", { name: /^Results.*1$/ }));
    const list = await screen.findByRole("dialog", { name: "Results" });
    expect(list.textContent).toContain("Linked by lead");
    fireEvent.click(within(list).getByRole("button", { name: "Page a" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Results" })).toBeNull());
  } finally {
    act(() => setMentions([]));
  }
});

const use = (costUsd: number, firstCallTokens: number | null, rewrites = 0) => ({
  costUsd,
  kinds: {
    input: { tokens: 10, costUsd: 0 },
    output: { tokens: 1000, costUsd: costUsd / 2 },
    cacheRead: { tokens: 50_000, costUsd: costUsd / 4 },
    cacheWrite: { tokens: 40_000, costUsd: costUsd / 4 },
  },
  firstCallTokens,
  expiredRewrites: { count: rewrites, tokens: rewrites * 100_000, costUsd: rewrites * 0.8 },
});

it("shows the room's estimated cost, and on a click each member's part, removed ones too", async () => {
  const uses: Record<string, ReturnType<typeof use>> = {
    s1: use(1, 40_000),
    s2: use(2, 180_000, 1),
  };
  const asked: string[] = [];
  callVerb.mockImplementation(async (name: string, input: { id: string }) => {
    if (name !== "sessions.tokenUse") return new Promise(() => {});
    asked.push(input.id);
    if (!uses[input.id]) throw new Error("gone");
    return { use: uses[input.id] };
  });
  const costs = (s1: number) =>
    memberSessions.reset(
      fromItems(
        [
          { id: "s1", status: "idle", permissionMode: "default", cost: s1 },
          { id: "s2", status: "stopped", permissionMode: "default", cost: 2 },
          { id: "s9", status: "idle", permissionMode: "default", cost: 0.5 },
        ],
        (x) => x.id,
      ),
    );
  costs(1);
  const removed = {
    ...room,
    members: room.members.map((m) =>
      m.name === "planner" ? { ...m, removedAt: "2026-12-11T10:00:00Z" } : m,
    ),
  };
  header(removed);
  // The header's figure comes with the session events: nothing is read for it.
  const button = screen.getByRole("button", { name: /^Estimated cost \$3\.50/ });
  expect(asked).toEqual([]);
  fireEvent.click(button);
  const details = await screen.findByRole("dialog");
  await within(details).findByText("Rewrites after an expired cache");
  const rows = within(details)
    .getAllByRole("row")
    .map((r) => r.textContent);
  expect(rows.slice(-3)).toEqual([
    "leadCouldn't read it",
    "investigator40k–$1.00",
    "planner (removed)180k1$2.00",
  ]);
  // A member's turn ends with a new cost: the header follows, the open figures read again.
  asked.length = 0;
  act(() => costs(3));
  expect(screen.getByRole("button", { name: /^Estimated cost \$5\.50/ })).toBeTruthy();
  await waitFor(() => expect(asked.toSorted()).toEqual(["s1", "s2", "s9"]));
});
