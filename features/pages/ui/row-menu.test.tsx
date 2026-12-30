// @vitest-environment happy-dom
// A page's row in the sidebar (T-43): right-click and its "…" open the same
// menu (Open, Open on the right, Show in Finder, Rename…, Link to a chat…, other features'
// entries, Delete page… last), and its actions call pages' verbs.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Page } from "../contract.ts";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: Record<string, unknown> }[],
  opened: [] as unknown[][],
  refuse: undefined as string | undefined,
  /** Refuses only this verb when set. */
  refuseOnly: undefined as string | undefined,
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    openView: (...args: unknown[]) => hub.opened.push(args),
    callVerb: async (name: string, input: Record<string, unknown>) => {
      hub.calls.push({ name, input });
      if (hub.refuse && (!hub.refuseOnly || name === hub.refuseOnly)) throw new Error(hub.refuse);
      if (name === "pages.update") return { page: { ...page("a"), title: input.title } };
      if (name === "sessions.list") {
        return { sessions: [{ id: "s1", title: "Planner", parentId: null, status: "idle" }] };
      }
      if (name === "rooms.list") return { rooms: [] };
      return {};
    },
    listenToHub: () => () => {},
    revealLabel: () => "Show in Finder",
  };
});

const { fromItems, setItemActions } = await import("@dev-hub/core/client");
const { TooltipProvider } = await import("@dev-hub/core/ui");
const { default: ui } = await import("./index.tsx");
const { pagesStore } = await import("./data.ts");
const { itemOf } = await import("./apply.ts");

function page(id: string, over: Partial<Page> = {}): Page {
  return {
    id,
    projectId: "p1",
    title: `Plan ${id}`,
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
  };
}

const PAGE_KIND = "pages.page";
const Row = ui.sidebarTree!.rows!.find((r) => r.kind === PAGE_KIND)!.Row;
const Background = () => (
  <>
    {ui.background?.map((B, i) => (
      <B key={i} />
    ))}
  </>
);

function draw() {
  render(
    <TooltipProvider>
      <Row id="a" count={0}>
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
  const more = await screen.findByRole("button", { name: "Actions for Plan a" });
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
  hub.refuseOnly = undefined;
  act(() => pagesStore.reset(fromItems([itemOf(page("a"))], (p) => p.id)));
  act(() => setItemActions(new Map()));
});
afterEach(cleanup);

it("offers the page's actions behind its … button, Delete last", async () => {
  draw();
  const menu = await openMenu();
  expect(labels(menu)).toEqual([
    "Open",
    "Open on the right",
    "Show in Finder",
    "Rename…",
    "Link to a chat…",
    "Delete page…",
  ]);
  expect(within(menu).getByRole("menuitem", { name: "Delete page…" }).dataset.variant).toBe(
    "destructive",
  );
});

it("opens the same menu on right-click", async () => {
  draw();
  fireEvent.contextMenu(screen.getByRole("button", { name: /^Plan a/ }));
  const menu = await screen.findByRole("menu");
  expect(labels(menu)).toContain("Rename…");
  expect(labels(menu).at(-1)).toBe("Delete page…");
});

it("puts other features' entries for a page before Delete", async () => {
  act(() =>
    setItemActions(
      new Map([
        [
          "page",
          [
            {
              on: "page",
              actions: (id: string, item?: unknown) => [
                {
                  type: "item" as const,
                  label: `Link ${id} (${(item as { title: string }).title})`,
                  onSelect: () => {},
                },
              ],
            },
          ],
        ],
      ]),
    ),
  );
  draw();
  const menu = await openMenu();
  expect(labels(menu).slice(-2)).toEqual(["Link a (Plan a)", "Delete page…"]);
});

it("opens the page in the center or on the right", async () => {
  draw();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Open" }));
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Open on the right" }));
  expect(hub.opened).toEqual([
    [{ kind: PAGE_KIND, params: { projectId: "p1", id: "a" } }, "center"],
    [{ kind: PAGE_KIND, params: { projectId: "p1", id: "a" } }, "right"],
  ]);
});

it("shows the page's file in the file browser through pages.reveal", async () => {
  draw();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Show in Finder" }));
  await settle();
  expect(hub.calls.find((c) => c.name === "pages.reveal")?.input).toEqual({
    projectId: "p1",
    id: "a",
  });
});

it("says so when the page's file couldn't be shown", async () => {
  hub.refuse = "the user's to call";
  hub.refuseOnly = "pages.reveal";
  draw();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Show in Finder" }));
  const alert = await screen.findByRole("alertdialog");
  expect(within(alert).getByText("The page's file couldn't be shown")).toBeTruthy();
  expect(within(alert).getByText(/user's to call/)).toBeTruthy();
});

it("renames the page through pages.update", async () => {
  draw();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Rename…" }));
  const dialog = await screen.findByRole("dialog");
  const input = within(dialog).getByRole("textbox");
  expect((input as HTMLInputElement).value).toBe("Plan a");
  fireEvent.change(input, { target: { value: "The plan" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  await settle();
  expect(hub.calls.find((c) => c.name === "pages.update")?.input).toEqual({
    projectId: "p1",
    id: "a",
    title: "The plan",
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows a refused rename in its dialog", async () => {
  hub.refuse = "a title is one line";
  draw();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Rename…" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "x" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  await settle();
  expect(within(dialog).getByText(/one line/i)).toBeTruthy();
});

it("deletes the page only after its confirmation", async () => {
  draw();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Delete page…" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(hub.calls.some((c) => c.name === "pages.delete")).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await settle();
  expect(hub.calls.find((c) => c.name === "pages.delete")?.input).toEqual({
    projectId: "p1",
    id: "a",
  });
});

it("opens Link to a chat… for the page", async () => {
  draw();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Link to a chat…" }));
  expect(await screen.findByRole("dialog")).toBeTruthy();
});

it("shows a refused chat link in an alert", async () => {
  hub.refuse = "the session is gone";
  hub.refuseOnly = "pages.linkChat";
  draw();
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Link to a chat…" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await within(dialog).findByText("Planner"));
  await settle();
  const alert = await screen.findByRole("alertdialog");
  expect(within(alert).getByText("The link didn't change")).toBeTruthy();
  expect(within(alert).getByText(/the session is gone/i)).toBeTruthy();
});
