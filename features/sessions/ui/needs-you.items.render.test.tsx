// @vitest-environment happy-dom
// Needs you holds what other features add (T-37): a kind registered through
// core's seam (here a stand-in for rooms' proposals) shows in the sidebar's
// count and as its own card in the deck, whatever else the sidebar shows. The
// card acts in place and leaves once its item goes; an item decided elsewhere
// stays in front with a note until the person moves on; Open shows the item's
// view in the right pane. The deck never names the feature.

import {
  layoutStore,
  setNeedsYouKinds,
  type NeedsYouCardProps,
  type NeedsYouEntry,
  type NeedsYouKind,
} from "@dev-hub/core/client";
import { Button, TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { NeedsYouDialog, queueLabel, QueueCount } from "./NeedsYou.tsx";

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    // Nothing of the sessions' own waits: only the feature's item.
    callVerb: async (name: string) => {
      if (name === "sessions.list") return { sessions: [] };
      if (name === "sessions.pending") return { requests: [] };
      if (name === "projects.list") return { projects: [] };
      return {};
    },
    listenToHub: () => () => {},
  };
});

/** A stand-in for a feature's kind: its items set by the test. */
function proposals(initial: NeedsYouEntry[]) {
  let items: readonly NeedsYouEntry[] = initial;
  const listeners = new Set<() => void>();
  const decided = new Set<string>();
  const set = (next: NeedsYouEntry[]) => {
    items = next;
    for (const l of listeners) l();
  };
  function Card({ id, gone, onAnswering, onOpen }: NeedsYouCardProps) {
    return (
      <div>
        <h3>Proposal {id}</h3>
        <span data-gone>{gone ?? "waiting"}</span>
        <Button
          type="button"
          disabled={gone !== null}
          onClick={() => {
            onAnswering("right");
            decided.add(id);
            set(items.filter((i) => i.id !== id));
          }}
        >
          OK
        </Button>
        <Button type="button" onClick={() => onOpen({ kind: "room", params: { id } })}>
          Open
        </Button>
      </div>
    );
  }
  const kind: NeedsYouKind = {
    kind: "room",
    read: () => items,
    subscribe: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    gone: (id) => (decided.has(id) ? "answered" : "withdrawn"),
    Card,
  };
  return { kind, set, decided, clicks: () => decided.size };
}

const settle = () => act(async () => await new Promise((r) => setTimeout(r, 300)));

function renderDeck() {
  return render(
    <TooltipProvider>
      <QueueCount />
      <NeedsYouDialog />
    </TooltipProvider>,
  );
}

afterEach(() => {
  cleanup();
  setNeedsYouKinds([]);
});

it("words the sidebar's count for sessions alone and with other things", () => {
  expect(queueLabel(1, 0)).toBe("1 session needs you");
  expect(queueLabel(3, 0)).toBe("3 sessions need you");
  expect(queueLabel(0, 1)).toBe("1 thing needs you");
  expect(queueLabel(2, 1)).toBe("3 things need you");
});

it("shows a feature's item in the count and the deck, and its card answers it in place", async () => {
  const p = proposals([{ id: "r1", since: "2026-12-07T08:40:00Z" }]);
  setNeedsYouKinds([p.kind]);
  renderDeck();
  const row = screen.getByRole("button", { name: /Needs you: 1 thing needs you/ });
  fireEvent.click(row);
  await settle();
  expect(screen.getByRole("heading", { name: "Proposal r1" })).toBeTruthy();
  expect(screen.getByText("1 of 1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  await settle();
  // Its item went as it was answered here: the deck empties and closes, and the row goes.
  expect(screen.queryByRole("heading", { name: "Proposal r1" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Needs you/ })).toBeNull();
});

it("keeps an item decided elsewhere in front, out of use, until the person moves on", async () => {
  const p = proposals([
    { id: "r1", since: "2026-12-07T08:40:00Z" },
    { id: "r2", since: "2026-12-07T08:41:00Z" },
  ]);
  setNeedsYouKinds([p.kind]);
  renderDeck();
  fireEvent.click(screen.getByRole("button", { name: /Needs you: 2 things need you/ }));
  await settle();
  expect(screen.getByRole("heading", { name: "Proposal r1" })).toBeTruthy();
  // The lead closed it meanwhile.
  act(() => p.set([{ id: "r2", since: "2026-12-07T08:41:00Z" }]));
  await settle();
  expect(screen.getByRole("heading", { name: "Proposal r1" })).toBeTruthy();
  expect(screen.getByText("Withdrawn")).toBeTruthy();
  expect(screen.getByText("withdrawn", { selector: "[data-gone]" })).toBeTruthy();
  expect((screen.getByRole("button", { name: "OK" }) as HTMLButtonElement).disabled).toBe(true);
  // Its way to open the item stays.
  expect((screen.getByRole("button", { name: "Open" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Next card" }));
  await settle();
  expect(screen.getByRole("heading", { name: "Proposal r2" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Proposal r1" })).toBeNull();
});

it("opens an item's own view in the right pane and closes the deck", async () => {
  const p = proposals([{ id: "r1", since: "2026-12-07T08:40:00Z" }]);
  setNeedsYouKinds([p.kind]);
  renderDeck();
  fireEvent.click(screen.getByRole("button", { name: /Needs you/ }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await settle();
  expect(layoutStore.getState().views.right).toEqual({ kind: "room", params: { id: "r1" } });
  expect(screen.queryByRole("heading", { name: "Proposal r1" })).toBeNull();
  // Not answered: it still waits.
  expect(screen.getByRole("button", { name: /Needs you: 1 thing/ })).toBeTruthy();
});

it("answers an item by its card's own buttons only: arrows and a horizontal key do nothing", async () => {
  const p = proposals([
    { id: "r1", since: "2026-12-07T08:40:00Z" },
    { id: "r2", since: "2026-12-07T08:41:00Z" },
  ]);
  setNeedsYouKinds([p.kind]);
  renderDeck();
  fireEvent.click(screen.getByRole("button", { name: /Needs you/ }));
  await settle();
  const front = () => document.querySelector<HTMLElement>("[data-deck-front]")!;
  fireEvent.keyDown(front(), { key: "ArrowRight" });
  fireEvent.keyDown(front(), { key: "ArrowLeft" });
  await settle();
  expect(p.clicks()).toBe(0);
  expect(screen.getByRole("heading", { name: "Proposal r1" })).toBeTruthy();
  expect(screen.getByText("1 of 2")).toBeTruthy();
  // Up still steps.
  fireEvent.keyDown(front(), { key: "ArrowUp" });
  await settle();
  expect(screen.getByRole("heading", { name: "Proposal r2" })).toBeTruthy();
});

it("says an item is no longer available once its feature is switched off while in front", async () => {
  const p = proposals([{ id: "r1", since: "2026-12-07T08:40:00Z" }]);
  setNeedsYouKinds([p.kind]);
  renderDeck();
  fireEvent.click(screen.getByRole("button", { name: /Needs you/ }));
  await settle();
  act(() => setNeedsYouKinds([]));
  await settle();
  expect(screen.getByText("Withdrawn")).toBeTruthy();
  expect(screen.getByText("No longer available here.")).toBeTruthy();
});
