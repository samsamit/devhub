// @vitest-environment happy-dom
// What needs you (pr-attention.md 3, 4) in the browser: the sidebar's block with its labels,
// order and targets, its full list, and a project's PRs without a ticket with Make a ticket,
// on verbs faked here.

import { layoutStore, type HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { PrView } from "../match.ts";
import type { NeedsYouList } from "../poller.ts";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  needsYou: [] as unknown[],
  unmatched: { prs: [] as unknown[], tickets: true },
  listeners: new Set<(e: HubEvent) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (name === "pulls.needsYou") return { projects: hub.needsYou };
      if (name === "pulls.unmatched") return hub.unmatched;
      if (name === "pulls.makeTicket") return { ticket: { id: "t9", key: "T-9" } };
      if (name === "projects.list") return { projects: [] };
      return {};
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { NeedsYouPrs, NeedsYouView } = await import("./needs-you.tsx");
const { PrPage, ProjectPrs } = await import("./pages.tsx");
const { namedKeys } = await import("./pr-card.tsx");

function pr(number: number, over: Partial<PrView> = {}): PrView {
  return {
    repo: "acme/shop",
    number,
    title: `PR ${number}`,
    url: `https://github.com/acme/shop/pull/${number}`,
    state: "open",
    headBranch: `b-${number}`,
    baseBranch: "main",
    author: "bob",
    updatedAt: `2026-12-0${(number % 9) + 1}T09:00:00Z`,
    mergedAt: null,
    closedAt: null,
    checks: null,
    review: null,
    attention: "none",
    ...over,
  };
}

const list = (prs: (PrView & { ticket: { id: string; key: string } | null })[]): NeedsYouList => [
  { id: "p1", name: "shop", prs },
];

beforeEach(() => {
  hub.calls = [];
  hub.needsYou = [];
  hub.unmatched = { prs: [], tickets: true };
  layoutStore.closeView?.("center");
  layoutStore.closeView?.("right");
});
afterEach(cleanup);

describe("Needs you · PRs in the sidebar", () => {
  it("shows nothing while nothing needs you", async () => {
    const { container } = render(<NeedsYouPrs />);
    await waitFor(() => expect(hub.calls.map((c) => c.name)).toContain("pulls.needsYou"));
    expect(container.textContent).toBe("");
  });

  it("labels each PR clearly, most urgent first, and opens its ticket or the PR", async () => {
    hub.needsYou = list([
      { ...pr(3, { attention: "readyToMerge" }), ticket: null },
      { ...pr(1, { attention: "reviewRequested" }), ticket: { id: "t1", key: "ENG-1" } },
      { ...pr(2, { attention: "checksFailing" }), ticket: null },
    ]);
    render(<NeedsYouPrs />);
    const rows = await screen.findAllByRole("button", { name: /PR/ });
    expect(rows.map((r) => r.textContent)).toEqual([
      "Needs you · PRs3",
      "#1 PR 1Review requested",
      "#2 PR 2Checks failing",
      "#3 PR 3Ready to merge",
    ]);
    fireEvent.click(rows[1]!);
    expect(layoutStore.getState().views.center).toEqual({ kind: "ticket", params: { id: "t1" } });
    fireEvent.click(rows[2]!);
    expect(layoutStore.getState().views.center).toEqual({
      kind: "pulls.pr",
      params: { repo: "acme/shop", number: "2" },
    });
    fireEvent.click(rows[0]!);
    expect(layoutStore.getState().views.center).toEqual({ kind: "pulls.needsYou", params: {} });
  });

  it("marks the PR shown wherever it was opened from, and opens that view, never a second", async () => {
    hub.needsYou = list([{ ...pr(2, { attention: "checksFailing" }), ticket: null }]);
    const opened = {
      kind: "pulls.pr",
      params: { repo: "acme/shop", number: "2", from: "pulls.needsYou" },
    };
    layoutStore.openView({ kind: "pulls.needsYou", params: {} }, "center");
    layoutStore.openView(opened, "right");
    render(<NeedsYouPrs />);
    const row = await screen.findByRole("button", { name: /#2 PR 2/ });
    expect(row.getAttribute("aria-current")).toBe("page");
    fireEvent.click(row);
    // The shown view moves to the center as core moves a view, keeping its way back; it
    // isn't shown twice.
    expect(layoutStore.getState().views).toEqual({ center: opened, right: null });
  });

  it("shows five and counts the rest; follows pulls.needsYou", async () => {
    hub.needsYou = list(
      [1, 2, 3, 4, 5, 6, 7].map((n) => ({
        ...pr(n, { attention: "reviewRequested" }),
        ticket: null,
      })),
    );
    render(<NeedsYouPrs />);
    expect(await screen.findByText("7 · 2 more")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /PR/ })).toHaveLength(6);
    await act(async () => {
      for (const l of hub.listeners) l({ type: "pulls.needsYou", projects: [] } as HubEvent);
    });
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("the full list groups by who must act, with No ticket where there is none", async () => {
    hub.needsYou = list([
      { ...pr(1, { attention: "changesRequested", review: "changesRequested" }), ticket: null },
      { ...pr(2, { attention: "reviewRequested" }), ticket: { id: "t2", key: "ENG-2" } },
    ]);
    render(<NeedsYouView />);
    const groups = await screen.findAllByRole("region");
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
      "Review requested",
      "Changes requested",
    ]);
    expect(within(groups[1]!).getByText("No ticket")).toBeTruthy();
    expect(within(groups[1]!).getByText("shop")).toBeTruthy();
    // The same card as a project's list, without the label its group already says.
    expect(within(groups[1]!).getByText("bob")).toBeTruthy();
    expect(within(groups[1]!.querySelector("ul")!).queryByText("Changes requested")).toBeNull();
    expect(within(groups[0]!).getByText("ENG-2")).toBeTruthy();
  });

  it("a PR the full list opens leads back to the list; a ticket opens as before", async () => {
    hub.needsYou = list([
      { ...pr(1, { attention: "changesRequested" }), ticket: null },
      { ...pr(2, { attention: "reviewRequested" }), ticket: { id: "t2", key: "ENG-2" } },
    ]);
    render(<NeedsYouView />);
    fireEvent.click(await screen.findByRole("button", { name: /#1 PR 1/ }));
    expect(layoutStore.getState().views.center).toEqual({
      kind: "pulls.pr",
      params: { repo: "acme/shop", number: "1", from: "pulls.needsYou" },
    });
    fireEvent.click(screen.getByRole("button", { name: /#2 PR 2/ }));
    expect(layoutStore.getState().views.center).toEqual({ kind: "ticket", params: { id: "t2" } });
  });
});

describe("a PR's card (T-48)", () => {
  const show = async (one: PrView) => {
    hub.unmatched = { prs: [one], tickets: true };
    render(<ProjectPrs params={{ projectId: "p1" }} />);
    return within((await screen.findAllByRole("listitem"))[0]!);
  };

  it("says who opened it, its state, checks, review, who must act, branches, update and key", async () => {
    const card = await show(
      pr(7, {
        title: "Sanitise chat HTML",
        headBranch: "eng-51-sanitise",
        baseBranch: "develop",
        author: "alice",
        attention: "reviewRequested",
        checks: { state: "failing", failing: 1, running: 0, total: 3 },
        review: "approved",
        updatedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      }),
    );
    expect(card.getByText("alice")).toBeTruthy();
    expect(card.getByText("Open")).toBeTruthy();
    expect(card.getByText("Checks failing (1 of 3)")).toBeTruthy();
    expect(card.getByText("Approved")).toBeTruthy();
    expect(card.getByText("Review requested")).toBeTruthy();
    expect(card.getByText("eng-51-sanitise")).toBeTruthy();
    expect(card.getByText("develop")).toBeTruthy();
    expect(card.getByText("updated 3 hours ago")).toBeTruthy();
    expect(card.getByText("ENG-51").getAttribute("title")).toMatch(/no ticket/i);
  });

  it("tones each state, and says a thing once when who must act already says it", async () => {
    const card = await show(
      pr(7, {
        state: "draft",
        attention: "changesRequested",
        review: "changesRequested",
        checks: { state: "running", failing: 0, running: 2, total: 2 },
      }),
    );
    expect(card.getByText("Draft").className).toContain("text-status-neutral");
    expect(card.getAllByText("Changes requested")).toHaveLength(1);
    expect(card.getByText("Checks running (2 of 2)").className).toContain("text-status-warning");
    expect(card.queryByText("Approved")).toBeNull();
  });

  it("leaves out what isn't known: no author, base, checks, review or key", async () => {
    const card = await show(
      pr(7, { author: null, baseBranch: null, title: "tidy up", headBranch: "tidy" }),
    );
    expect(card.queryByText("→")).toBeNull();
    expect(card.queryByText(/checks/i)).toBeNull();
    expect(card.getByText("tidy")).toBeTruthy();
    expect(card.queryAllByText(/^[A-Z]+-\d+$/)).toHaveLength(0);
  });

  it("says ready to merge once, without approved and passing beside it", async () => {
    const card = await show(
      pr(7, {
        attention: "readyToMerge",
        review: "approved",
        checks: { state: "passing", failing: 0, running: 0, total: 2 },
      }),
    );
    expect(card.getByText("Ready to merge")).toBeTruthy();
    expect(card.queryByText("Approved")).toBeNull();
    expect(card.queryByText("Checks passing")).toBeNull();
  });

  it("takes no version number or branch prefix for a key", () => {
    const keys = (title: string, headBranch: string) => namedKeys({ title, headBranch });
    expect(keys("Bump lodash", "dependabot/npm_and_yarn/lodash-4.17.21")).toEqual([]);
    expect(keys("Node 24", "renovate/node-24.x")).toEqual([]);
    expect(keys("Support UTF-8 filenames", "fix-123-typo")).toEqual([]);
    expect(keys("Cut release-2026.12", "release-2026.12")).toEqual([]);
    expect(keys("ENG-51 Sanitise HTML", "eng-51-sanitise")).toEqual(["ENG-51"]);
    expect(keys("tidy", "t-48-pr-cards")).toEqual(["T-48"]);
  });
});

describe("back from one PR (T-48)", () => {
  it("leads back to where it was opened from", async () => {
    render(<PrPage params={{ repo: "acme/shop", number: "7", from: "pulls.project:p1" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Pull requests without a ticket" }));
    expect(layoutStore.getState().views.center).toEqual({
      kind: "pulls.project",
      params: { projectId: "p1" },
    });
    cleanup();
    render(<PrPage params={{ repo: "acme/shop", number: "7", from: "pulls.needsYou" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Pull requests that need you" }));
    expect(layoutStore.getState().views.center).toEqual({ kind: "pulls.needsYou", params: {} });
  });

  it("opens the list in the pane the PR is in", () => {
    const params = { repo: "acme/shop", number: "7", from: "pulls.project:p1" };
    layoutStore.openView({ kind: "pulls.pr", params }, "right");
    render(<PrPage params={params} />);
    fireEvent.click(screen.getByRole("button", { name: "Pull requests without a ticket" }));
    expect(layoutStore.getState().views.right).toEqual({
      kind: "pulls.project",
      params: { projectId: "p1" },
    });
  });

  it("offers no way back when opened from the sidebar or with an unknown origin", () => {
    render(<PrPage params={{ repo: "acme/shop", number: "7" }} />);
    expect(screen.queryByRole("button", { name: /Pull requests/ })).toBeNull();
    cleanup();
    render(<PrPage params={{ repo: "acme/shop", number: "7", from: "elsewhere" }} />);
    expect(screen.queryByRole("button", { name: /Pull requests/ })).toBeNull();
  });
});

describe("a project's PRs without a ticket", () => {
  it("lists them with who must act; Make a ticket makes one and opens it", async () => {
    hub.unmatched = {
      prs: [pr(7, { attention: "reviewRequested", title: "Sanitise HTML" }), pr(8)],
      tickets: true,
    };
    render(<ProjectPrs params={{ projectId: "p1" }} />);
    expect(await screen.findByText("Sanitise HTML")).toBeTruthy();
    expect(screen.getByText("Review requested")).toBeTruthy();
    const make = screen.getAllByRole("button", { name: /Make a ticket/ });
    expect(make).toHaveLength(2);
    fireEvent.click(make[0]!);
    await waitFor(() =>
      expect(layoutStore.getState().views.center).toEqual({
        kind: "ticket",
        params: { id: "t9" },
      }),
    );
    expect(hub.calls.find((c) => c.name === "pulls.makeTicket")!.input).toEqual({
      projectId: "p1",
      number: 7,
    });
    expect(screen.getByRole("link", { name: "Open #7 on GitHub" }).getAttribute("href")).toBe(
      "https://github.com/acme/shop/pull/7",
    );
  });

  it("opens a PR with the way back to this list", async () => {
    hub.unmatched = { prs: [pr(7)], tickets: true };
    render(<ProjectPrs params={{ projectId: "p1" }} />);
    fireEvent.click(await screen.findByRole("button", { name: /#7 PR 7/ }));
    expect(layoutStore.getState().views.center).toEqual({
      kind: "pulls.pr",
      params: { repo: "acme/shop", number: "7", from: "pulls.project:p1" },
    });
  });

  it("offers no Make a ticket while tickets is off, and says when every PR is on a ticket", async () => {
    hub.unmatched = { prs: [pr(7)], tickets: false };
    const { unmount } = render(<ProjectPrs params={{ projectId: "p1" }} />);
    expect(await screen.findByText("PR 7")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Make a ticket/ })).toBeNull();
    unmount();
    hub.unmatched = { prs: [], tickets: true };
    render(<ProjectPrs params={{ projectId: "p1" }} />);
    expect(await screen.findByText("Every open pull request is on a ticket")).toBeTruthy();
  });
});
