// @vitest-environment happy-dom
// The ticket mention (docs/specs/mentions.md 3): which ticket a key names, the
// chip's live state, its waiting session shown through core's Mention, and
// the click opening the ticket beside the chat.

import {
  fromItems,
  layoutStore,
  MentionScopeProvider,
  setMentions,
  type MentionKind,
} from "@dev-hub/core/client";
import { Markdown } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Ticket } from "../contract.ts";
import { ticketsContext } from "./context.ts";
import { projectsStore, ticketsStore } from "./data.ts";
import { findTickets, ticketFor, ticketsMentions, waitingSession } from "./mentions.tsx";

const callVerb = vi.hoisted(() => vi.fn());
const hub = vi.hoisted(() => ({ onEvent: null as null | ((e: { type: string }) => void) }));
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  listenToHub: (l: { onEvent: (e: { type: string }) => void }) => {
    hub.onEvent = l.onEvent;
    return () => {};
  },
}));

const ticket = (over: Partial<Ticket>): Ticket =>
  ({
    id: "t1",
    projectId: "p1",
    number: 1,
    key: "T-1",
    title: "Idempotent invoices",
    state: "doing",
    category: "open",
    stateKnown: true,
    createdAt: "",
    updatedAt: "",
    sessionIds: [],
    roomIds: [],
    fields: {},
    commentCount: 0,
    source: null,
    ...over,
  }) as Ticket;

const projects = [
  { id: "p1", name: "billing", path: "/b", hidden: false },
  { id: "p2", name: "web", path: "/w", hidden: false },
];

describe("which ticket a mention picks (context-picker.md 1)", () => {
  it("is the ticket its chip shows, as an item with its project", () => {
    ticketsStore.reset(fromItems([ticket({}), ticket({ id: "t2", projectId: "p2" })], (t) => t.id));
    projectsStore.reset(fromItems(projects, (p) => p.id));
    const pick = (params: Record<string, string>, project?: string) =>
      ticketsContext.fromMention!("t-1", params, { project });
    expect(pick({}, "p2")).toMatchObject({
      kind: "ticket",
      target: "T-1",
      params: { project: "p2" },
      title: "Idempotent invoices",
    });
    expect(pick({ project: "billing" })?.params).toEqual({ project: "p1" });
    expect(pick({}, "elsewhere")).toBeNull();
    ticketsStore.reset(fromItems([], (t: Ticket) => t.id));
    projectsStore.reset(fromItems([] as typeof projects, (p) => p.id));
  });
});

describe("which ticket a key names", () => {
  const tickets = [
    ticket({}),
    ticket({ id: "t2", projectId: "p2" }),
    ticket({ id: "t3", key: "T-7", source: { key: "ENG-43" } as Ticket["source"] }),
  ];
  it("prefers the chat's project, then the one ticket with it", () => {
    expect(ticketFor(tickets, projects, "T-1", undefined, "p2")).toBe("t2");
    expect(ticketFor(tickets, projects, "eng-43", undefined, undefined)).toBe("t3");
  });
  it("leaves a key two projects share unresolved unless the link names one", () => {
    expect(ticketFor(tickets, projects, "T-1", undefined, "elsewhere")).toBe("");
    expect(ticketFor(tickets, projects, "T-1", "web", undefined)).toBe("t2");
    expect(ticketFor(tickets, projects, "T-1", "p1", undefined)).toBe("t1");
    expect(ticketFor(tickets, projects, "T-9", undefined, "p1")).toBe("");
  });
  it("finds keys as words of their own", () => {
    expect(
      findTickets("T-12, ENG-43 and (T-3). Not x-T-4, T-5x, v1.2-3 or /tmp/T-6.", {}).map(
        (m) => m.target,
      ),
    ).toEqual(["T-12", "ENG-43", "T-3"]);
  });
  it("finds the waiting session among a ticket's sessions and their subsessions", () => {
    const sessions = [
      { id: "s1", projectId: "p1", parentId: null, title: "", status: "running" as const },
      { id: "s2", projectId: "p1", parentId: "s1", title: "", status: "waiting" as const },
      { id: "s3", projectId: "p1", parentId: null, title: "", status: "waiting" as const },
    ];
    expect(waitingSession(["s1"], sessions)).toBe("s2");
    expect(waitingSession(["s9"], sessions)).toBe("");
  });
});

describe("the ticket chip", () => {
  let sessions: { id: string; projectId: string; parentId: null; title: string; status: string }[];
  const RequestChip = vi.fn(({ target }: { target: string }) => <span>request of {target}</span>);
  const request: MentionKind = { kind: "request", Chip: RequestChip };

  beforeEach(() => {
    sessions = [];
    setMentions([...ticketsMentions, request]);
    callVerb.mockImplementation(async (name: string) => {
      if (name === "tickets.list") return { tickets: [ticket({ sessionIds: ["s1"] })] };
      if (name === "projects.list") return { projects };
      if (name === "sessions.list") return { sessions };
      if (name === "hub.features") return { features: [] };
      throw new Error(`unexpected verb ${name}`);
    });
  });
  afterEach(() => {
    cleanup();
    setMentions([]);
    callVerb.mockReset();
    layoutStore.closeView("right");
    layoutStore.closeView("center");
  });

  const chat = (text: string, pane = "center") =>
    render(
      <div data-pane={pane}>
        <MentionScopeProvider project="p1">
          <Markdown text={text} />
        </MentionScopeProvider>
      </div>,
    );

  it("shows the live state and opens the ticket in the right pane", async () => {
    chat("T-1 is next; UTF-8 is not a ticket.");
    const chip = await screen.findByRole("button", { name: /^Open ticket T-1/ });
    expect(chip.textContent).toContain("Doing");
    expect(screen.queryByRole("button", { name: /UTF-8/ })).toBeNull();
    act(() =>
      hub.onEvent!({ type: "tickets.upserted", ticket: ticket({ state: "review" }) } as never),
    );
    // The store applies events in a batch, on the next frame.
    await vi.waitFor(() => expect(chip.textContent).toContain("Review"));
    fireEvent.click(chip);
    expect(layoutStore.getState().views.right).toEqual({ kind: "ticket", params: { id: "t1" } });
  });

  it("opens in the right pane from a chat in the right pane too, Alt-click in the center", async () => {
    chat("T-1", "right");
    const chip = await screen.findByRole("button", { name: /^Open ticket T-1/ });
    fireEvent.click(chip);
    expect(layoutStore.getState().views.right).toEqual({ kind: "ticket", params: { id: "t1" } });
    fireEvent.click(chip, { altKey: true });
    expect(layoutStore.getState().views.center).toEqual({ kind: "ticket", params: { id: "t1" } });
  });

  it("says Needs you while a session waits, and hands its request to the request chip", async () => {
    sessions = [{ id: "s1", projectId: "p1", parentId: null, title: "", status: "waiting" }];
    chat("T-1");
    const chip = await screen.findByRole("button", { name: /^Open ticket T-1/ });
    await vi.waitFor(() => expect(chip.textContent).toContain("Needs you"));
    fireEvent.focus(chip);
    expect(await screen.findByText("request of s1")).toBeTruthy();
  });

  it("shows a linked key it doesn't know as not found", async () => {
    const { container } = chat("[T-99](devhub:ticket/T-99)");
    await vi.waitFor(() =>
      expect(container.querySelector(".line-through")?.textContent).toBe("T-99"),
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
