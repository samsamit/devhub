// @vitest-environment happy-dom
// A room proposal waiting for the person (T-37): rooms' Needs you kind lists
// every proposal, in every project, and its card (in the deck and under the
// lead's rooms.propose call) shows the title, project, linked ticket, members
// with their candidates and the goal folded, with OK and Decline on the card.

import { fromItems, setBadges, type BadgeComponent } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Room } from "../contract.ts";
import { roomsStore } from "./data.ts";
import { proposalGone, proposalsKind, proposalsOf } from "./needs-you.ts";
import { DeckProposal, ProposeCall } from "./ProposalCard.tsx";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  listenToHub: () => () => {},
}));

const room = (id: string, extra: Partial<Room> = {}): Room => ({
  id,
  projectId: "p-acme",
  title: `Room ${id}`,
  goal: "PLANNING ONLY.\nProduce a reviewable plan for the team lead role.",
  status: "proposed",
  proposedBy: "agent",
  sincePerson: 0,
  lastForYou: null,
  members: [
    {
      name: "investigator",
      role: "dev-hub:code-investigator",
      sessionId: null,
      candidate: { id: "c1", revision: 1 },
    },
    { name: "critic", role: "dev-hub:plan-critic", sessionId: null, candidate: null },
    { name: "lead", role: "lead", sessionId: null, candidate: null },
  ],
  createdAt: "2026-12-07T08:40:00.000Z",
  updatedAt: "2026-12-07T08:40:00.000Z",
  ...extra,
});

const calls: { name: string; input: unknown }[] = [];
let rooms: Room[] = [];

beforeEach(() => {
  calls.length = 0;
  rooms = [room("r1")];
  callVerb.mockImplementation(async (name: string, input: unknown) => {
    calls.push({ name, input });
    if (name === "rooms.list") return { rooms };
    if (name === "rooms.settings") return { pauseAfter: 20 };
    if (name === "projects.list") return { projects: [{ id: "p-acme", name: "acme" }] };
    if (name === "sessions.list") return { sessions: [] };
    if (name === "sessions.account") return { limits: {} };
    if (name === "rooms.approve") return { room: { ...room("r1"), status: "open" } };
    if (name === "rooms.decline") return { roomId: "r1" };
    throw new Error(`unexpected ${name}`);
  });
  // The tickets feature marks a room with its ticket's key.
  const TicketKey: BadgeComponent = ({ id }) => (id === "r1" ? <span>ENG-34</span> : null);
  setBadges(new Map([["room", [TicketKey]]]));
});
afterEach(() => {
  cleanup();
  setBadges(new Map());
  roomsStore.reset(fromItems([], (r: Room) => r.id));
});

describe("rooms' Needs you kind", () => {
  it("lists every proposal, in every project, oldest first, and keeps the list while it stands", () => {
    const state = fromItems(
      [
        room("late", { createdAt: "2026-12-07T09:00:00Z", projectId: "p-dev-hub" }),
        room("open", { status: "open" }),
        room("early", { createdAt: "2026-12-07T08:00:00Z" }),
        room("closed", { status: "closed" }),
      ],
      (r) => r.id,
    );
    const first = proposalsOf(state);
    expect(first).toEqual([
      { id: "early", since: "2026-12-07T08:00:00Z" },
      { id: "late", since: "2026-12-07T09:00:00Z" },
    ]);
    // A message bumps a room: the same proposals give back the same list.
    expect(proposalsOf(state, first)).toBe(first);
  });

  it("tells an OK or a decline (the person's) from the lead closing it", () => {
    expect(proposalGone(room("r", { status: "open" }))).toBe("answered");
    expect(proposalGone(undefined)).toBe("answered");
    expect(proposalGone(room("r", { status: "closed" }))).toBe("withdrawn");
  });

  it("loads the rooms while listened to, and follows a proposal OKed", async () => {
    const listener = vi.fn();
    const off = proposalsKind.subscribe(listener);
    await waitFor(() => expect(proposalsKind.read().map((e) => e.id)).toEqual(["r1"]));
    act(() => {
      roomsStore.dispatch({ type: "rooms.upserted", room: { ...room("r1"), status: "open" } });
      roomsStore.flush();
    });
    expect(proposalsKind.read()).toEqual([]);
    expect(listener).toHaveBeenCalled();
    off();
  });
});

const props = () => ({
  id: "r1",
  gone: null,
  onAnswering: vi.fn(),
  onFailed: vi.fn(),
  onOpen: vi.fn(),
});

describe("the proposal's card in Needs you", () => {
  it("shows the title, project, ticket, members with candidates and the goal folded", async () => {
    render(
      <TooltipProvider>
        <DeckProposal {...props()} />
      </TooltipProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Room r1" })).toBeTruthy();
    expect(screen.getByText("Room proposal")).toBeTruthy();
    await screen.findByText("acme");
    expect(screen.getByText("ENG-34")).toBeTruthy();
    expect(screen.getByText("proposed by the lead")).toBeTruthy();
    const members = screen.getByRole("list", { name: "Members" });
    expect(members.textContent).toContain("investigatordev-hub:code-investigatorCandidate");
    expect(members.textContent).toContain("criticdev-hub:plan-critic");
    expect(members.textContent).toContain("leadthe lead");
    expect(screen.getByText(/Hire its candidate in Hirings/)).toBeTruthy();
    expect(screen.getByText(/PLANNING ONLY/).className).toContain("line-clamp-2");
    expect(screen.getByText(/PLANNING ONLY/).textContent).toBe(
      "PLANNING ONLY. Produce a reviewable plan for the team lead role.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Whole goal" }));
    expect(screen.getByText(/PLANNING ONLY/).className).not.toContain("line-clamp-2");
  });

  it("OKs it as the person's click, leaving right; Open shows the room view", async () => {
    const p = props();
    render(
      <TooltipProvider>
        <DeckProposal {...p} />
      </TooltipProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Start the room" }));
    expect(p.onAnswering).toHaveBeenCalledWith("right");
    await waitFor(() =>
      expect(calls).toContainEqual({
        name: "rooms.approve",
        input: { projectId: "p-acme", roomId: "r1" },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open room Room r1" }));
    expect(p.onOpen).toHaveBeenCalledWith({ kind: "room", params: { id: "r1" } });
  });

  it("declines it only after the confirmation, leaving left", async () => {
    const p = props();
    render(
      <TooltipProvider>
        <DeckProposal {...p} />
      </TooltipProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
    expect(calls.some((c) => c.name === "rooms.decline")).toBe(false);
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(
      [...confirm.querySelectorAll("button")].find((b) => b.textContent === "Decline")!,
    );
    expect(p.onAnswering).toHaveBeenCalledWith("left");
    await waitFor(() => expect(calls.some((c) => c.name === "rooms.decline")).toBe(true));
  });

  it("says why the OK failed and hands the failure to the deck", async () => {
    callVerb.mockImplementation(async (name: string) => {
      if (name === "rooms.list") return { rooms };
      if (name === "rooms.approve") throw new Error("the role dev-hub:plan-critic can't join");
      return { pauseAfter: 20, projects: [], sessions: [], limits: {} };
    });
    const p = props();
    render(
      <TooltipProvider>
        <DeckProposal {...p} />
      </TooltipProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Start the room" }));
    expect(await screen.findByText(/can't join/)).toBeTruthy();
    expect(p.onFailed).toHaveBeenCalledWith(expect.stringMatching(/can't join/));
  });
});

describe("the proposal under the lead's rooms.propose call", () => {
  const call = (result: Room | null) => ({
    input: {},
    result: result ? JSON.stringify({ room: result }) : null,
    status: result ? ("done" as const) : ("running" as const),
  });

  it("shows the same card with OK and Decline while it waits, then how it stands", async () => {
    render(
      <TooltipProvider>
        <ProposeCall {...call(room("r1"))} />
      </TooltipProvider>,
    );
    expect(await screen.findByRole("button", { name: "Start the room" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Decline" })).toBeTruthy();
    act(() => {
      roomsStore.dispatch({ type: "rooms.upserted", room: { ...room("r1"), status: "open" } });
      roomsStore.flush();
    });
    expect(screen.queryByRole("button", { name: "Start the room" })).toBeNull();
    expect(screen.getByText("Open")).toBeTruthy();
    expect(screen.getByRole("button", { name: "View room" })).toBeTruthy();
    expect(screen.getByText("Room: Room r1")).toBeTruthy();
  });

  it("says Declined once the proposal is gone, and nothing while the call runs", async () => {
    rooms = [];
    const { container } = render(
      <TooltipProvider>
        <ProposeCall {...call(null)} />
      </TooltipProvider>,
    );
    expect(container.textContent).toBe("");
    cleanup();
    render(
      <TooltipProvider>
        <ProposeCall {...call(room("r1"))} />
      </TooltipProvider>,
    );
    expect(await screen.findByText("Declined")).toBeTruthy();
  });
});
