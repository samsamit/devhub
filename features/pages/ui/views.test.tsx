// @vitest-environment happy-dom
// Pages' views on verbs faked here: the ticket's Pages tab (hidden without
// pages; its own pages and its sessions' and rooms'), and the page view's states (loading, a
// deleted page, the meta line with its ticket, delete behind a confirmation).

import type { HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Page } from "../contract.ts";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: Record<string, unknown> }[],
  pages: [] as Page[],
  listeners: new Set<(e: HubEvent) => void>(),
  refuseReveal: undefined as string | undefined,
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: Record<string, unknown>) => {
      hub.calls.push({ name, input });
      if (name === "projects.list") return { projects: [{ id: "p1", name: "billing" }] };
      if (name === "sessions.list") {
        return {
          sessions: [
            { id: "s1", title: "Planner", status: "idle" },
            { id: "s2", title: "Builder", status: "idle" },
          ],
        };
      }
      if (name === "rooms.list") {
        return { rooms: [{ id: "r1", title: "T-1 room", status: "open" }] };
      }
      if (name === "pages.list") {
        return { pages: hub.pages.map(({ html, ...p }) => ({ ...p, size: html.length })) };
      }
      if (name === "pages.get") {
        const page = hub.pages.find((p) => p.id === input.id);
        if (!page) throw new Error(`no page "${String(input.id)}" in this project`);
        return { page };
      }
      if (name === "pages.delete") return { id: input.id };
      if (name === "pages.reveal") {
        if (hub.refuseReveal) throw new Error(hub.refuseReveal);
        return { path: "/home/.dev-hub/pages/p1/a.html" };
      }
      if (name === "tickets.get") {
        return { ticket: { id: input.ticketId, sessionIds: ["s1"], roomIds: ["r1"] } };
      }
      return {};
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
    revealLabel: () => "Show in Finder",
  };
});

const { TicketPages } = await import("./TicketPages.tsx");
const { PageView } = await import("./PageView.tsx");
const { forgetTicketChats, pagesStore, useTicketPageIds } = await import("./data.ts");
const { PagesCount, useHasPages } = await import("./TicketPages.tsx");
const { emptyState } = await import("@dev-hub/core/client");
const { TooltipProvider } = await import("@dev-hub/core/ui");
// The shell provides the tooltips' provider.
const view = (params: Record<string, string>) =>
  render(
    <TooltipProvider>
      <PageView params={params} pane="center" />
    </TooltipProvider>,
  );

const page = (id: string, over: Partial<Page> = {}): Page => ({
  id,
  projectId: "p1",
  title: `Page ${id}`,
  html: `<h1>${id}</h1>`,
  revision: 1,
  ticket: null,
  chats: [],
  files: [],
  createdBy: "s1",
  updatedBy: "s1",
  createdAt: "2026-12-03T09:00:00.000Z",
  updatedAt: "2026-12-03T09:00:00.000Z",
  ...over,
});

beforeEach(() => {
  hub.calls = [];
  hub.pages = [];
  pagesStore.reset(emptyState);
  forgetTicketChats();
});
afterEach(cleanup);

describe("the ticket's Pages tab (ticket-page.md 5)", () => {
  function Probe({ id }: { id: string }) {
    const ids = useTicketPageIds(id);
    return (
      <p>
        {useHasPages(id) ? "shown" : "hidden"}: {ids.join(",")}
      </p>
    );
  }

  it("hides for a ticket without pages", async () => {
    hub.pages = [page("a")];
    render(<Probe id="t1" />);
    await waitFor(() => expect(hub.calls.some((c) => c.name === "pages.list")).toBe(true));
    expect(screen.getByText("hidden:")).toBeTruthy();
  });

  it("lists the ticket's pages and its sessions' and rooms' pages, opening beside the page", async () => {
    hub.pages = [
      page("a", { ticket: { id: "t1", key: "T-1" } }),
      page("b"),
      page("c", { chats: [{ kind: "session", id: "s1" }] }),
      page("d", { chats: [{ kind: "room", id: "r1" }] }),
      page("e", { chats: [{ kind: "session", id: "other" }] }),
    ];
    render(
      <>
        <Probe id="t1" />
        <PagesCount id="t1" passive />
        <TicketPages id="t1" pane="right" />
      </>,
    );
    expect(await screen.findByText("Page a")).toBeTruthy();
    expect(await screen.findByText("Page c")).toBeTruthy();
    expect(screen.getByText("Page d")).toBeTruthy();
    expect(screen.queryByText("Page b")).toBeNull();
    expect(screen.queryByText("Page e")).toBeNull();
    expect(screen.getByText("3")).toBeTruthy();
    expect(hub.calls.filter((c) => c.name === "tickets.get")).toHaveLength(1);
    // The ticket gains a session: its page joins.
    await act(async () => {
      for (const l of hub.listeners) {
        l({
          type: "tickets.upserted",
          ticket: { id: "t1", sessionIds: ["s1", "other"], roomIds: ["r1"] },
        } as never);
      }
    });
    expect(await screen.findByText("Page e")).toBeTruthy();
  });
});

describe("PageView", () => {
  const params = { projectId: "p1", id: "a" };

  it("says a page that is gone was deleted", async () => {
    view(params);
    expect(await screen.findByText("No such page")).toBeTruthy();
    expect(screen.getByText(/It was deleted/)).toBeTruthy();
  });

  it("shows who wrote it and its ticket, then the page in its frame", async () => {
    hub.pages = [page("a", { ticket: { id: "t1", key: "T-1" } })];
    const { container } = view(params);
    expect(await screen.findByText("T-1")).toBeTruthy();
    expect(await screen.findByText("Planner")).toBeTruthy();
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
  });

  it("redraws the page when a save arrives", async () => {
    hub.pages = [page("a")];
    const { container } = view(params);
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    act(() => {
      for (const l of hub.listeners) {
        l({ type: "pages.saved", page: page("a", { revision: 2, html: "<h1>two</h1>" }) });
      }
      pagesStore.flush();
    });
    await waitFor(() =>
      expect(container.querySelector("iframe")!.getAttribute("srcdoc")).toContain("<h1>two</h1>"),
    );
  });

  it("puts other features' entries for the page in its header menu, before Delete", async () => {
    const { setItemActions } = await import("@dev-hub/core/client");
    act(() =>
      setItemActions(
        new Map([
          [
            "page",
            [
              {
                on: "page",
                actions: (id: string) => [
                  { type: "item" as const, label: `Link ${id} to ticket…`, onSelect: () => {} },
                ],
              },
            ],
          ],
        ]),
      ),
    );
    hub.pages = [page("a")];
    view(params);
    fireEvent.pointerDown(await screen.findByRole("button", { name: "Page actions" }), {
      button: 0,
      ctrlKey: false,
    });
    const items = (await screen.findAllByRole("menuitem")).map((el) => el.textContent);
    expect(items).toEqual([
      "Show in Finder",
      "Link to a chat…",
      "Link a to ticket…",
      "Delete page…",
    ]);
    act(() => setItemActions(new Map()));
  });

  it("shows the page's file from its header menu, and says so when it can't", async () => {
    hub.pages = [page("a")];
    view(params);
    const openMenu = async () =>
      fireEvent.pointerDown(await screen.findByRole("button", { name: "Page actions" }), {
        button: 0,
        ctrlKey: false,
      });
    await openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show in Finder" }));
    await waitFor(() =>
      expect(hub.calls.find((c) => c.name === "pages.reveal")?.input).toEqual({
        projectId: "p1",
        id: "a",
      }),
    );
    hub.refuseReveal = "projects.reveal: /x doesn't exist";
    await openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show in Finder" }));
    expect(await screen.findByText("The page's file couldn't be shown")).toBeTruthy();
    expect(screen.getByText(/doesn't exist/)).toBeTruthy();
    hub.refuseReveal = undefined;
  });

  it("deletes only after the confirmation", async () => {
    hub.pages = [page("a")];
    view(params);
    fireEvent.pointerDown(await screen.findByRole("button", { name: "Page actions" }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByText("Delete page…"));
    expect(await screen.findByText(/Delete the page “Page a”\?/)).toBeTruthy();
    expect(hub.calls.some((c) => c.name === "pages.delete")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(hub.calls.find((c) => c.name === "pages.delete")?.input).toEqual({
        projectId: "p1",
        id: "a",
      }),
    );
  });

  it("shows the chats it is linked to, and unlinks one", async () => {
    hub.pages = [page("a", { chats: [{ kind: "room", id: "r1" }] })];
    view(params);
    expect(await screen.findByText("T-1 room")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unlink from T-1 room" }));
    await waitFor(() =>
      expect(hub.calls.find((c) => c.name === "pages.linkChat")?.input).toEqual({
        projectId: "p1",
        id: "a",
        chat: { kind: "room", id: "r1" },
        linked: false,
      }),
    );
  });

  it("links to a session of its project from the actions menu", async () => {
    hub.pages = [page("a", { chats: [{ kind: "session", id: "s1" }] })];
    view(params);
    fireEvent.pointerDown(await screen.findByRole("button", { name: "Page actions" }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByText("Link to a chat…"));
    // The linked one isn't offered again.
    fireEvent.click(await screen.findByRole("option", { name: /Builder/ }));
    expect(screen.queryByRole("option", { name: /Planner/ })).toBeNull();
    await waitFor(() =>
      expect(hub.calls.find((c) => c.name === "pages.linkChat")?.input).toEqual({
        projectId: "p1",
        id: "a",
        chat: { kind: "session", id: "s2" },
        linked: true,
      }),
    );
  });
});
