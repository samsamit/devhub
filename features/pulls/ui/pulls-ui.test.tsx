// @vitest-environment happy-dom
// Pull requests in the browser: the stores' pure steps, the ticket page's fold (decision 4),
// the marks on sessions and cards, and the project's GitHub part, on verbs faked here.

import type { HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { PrView } from "../match.ts";
import type { RepoStatus } from "../poller.ts";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  forProject: {} as Record<string, unknown>,
  detail: new Promise<unknown>(() => {}),
  listeners: new Set<(e: HubEvent) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (name === "projects.list") return { projects: [{ id: "p1" }] };
      if (name === "pulls.forProject") return hub.forProject;
      if (name === "pulls.pullRequest") return hub.detail;
      if (name === "pulls.refresh") throw new Error("acme/shop was checked 3 s ago");
      return {};
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const data = await import("./data.ts");
const { forgetDetails } = await import("./detail-data.ts");
const { SessionPrBadge } = await import("./marks.tsx");
const { PrChip } = await import("./chip.tsx");
const { PrHeaderChip } = await import("./tab.tsx");
const { default: pullsUi } = await import("./index.tsx");
const { ProjectGitHub } = await import("./ProjectGitHub.tsx");
const { emptyState } = await import("@dev-hub/core/client");

function pr(number: number, over: Partial<PrView> = {}): PrView {
  return {
    repo: "acme/shop",
    number,
    title: `PR ${number}`,
    url: `https://github.com/acme/shop/pull/${number}`,
    state: "open",
    headBranch: `eng-1-${number}`,
    baseBranch: "main",
    author: "bob",
    updatedAt: "2026-12-01T09:00:00Z",
    mergedAt: null,
    closedAt: null,
    checks: { state: "failing", failing: 1, running: 0, total: 3 },
    review: "changesRequested",
    attention: "none",
    ...over,
  };
}

function status(over: Partial<RepoStatus> = {}): RepoStatus {
  return {
    projectId: "p1",
    repo: "acme/shop",
    remote: "origin",
    state: "ok",
    message: null,
    account: "ann",
    accountSource: "GITHUB_TOKEN",
    checkedAt: new Date(Date.now() - 120_000).toISOString(),
    nextCheckAt: null,
    budget: { remaining: 4321, resetAt: new Date(Date.now() + 3_600_000).toISOString() },
    watched: true,
    indexed: true,
    ...over,
  };
}

const send = async (event: object) => {
  await act(async () => {
    for (const l of hub.listeners) l(event as HubEvent);
    data.prStore.flush();
    data.matchStore.flush();
    data.statusStore.flush();
  });
};

beforeEach(() => {
  hub.calls = [];
  hub.detail = new Promise<unknown>(() => {});
  forgetDetails();
  hub.forProject = {
    status: status(),
    prs: [pr(2731)],
    matches: [
      { on: "ticket", id: "t1", prs: [2731, 2700, 2650, 2600] },
      { on: "session", id: "s1", prs: [2731] },
    ],
    matched: [
      pr(2731),
      pr(2700, { state: "merged", mergedAt: "2026-11-29T09:00:00Z" }),
      pr(2650, { state: "merged", mergedAt: "2026-11-20T09:00:00Z" }),
      pr(2600, { state: "closed", closedAt: "2026-11-10T09:00:00Z" }),
    ],
  };
});
afterEach(cleanup);

describe("the stores' pure steps", () => {
  it("keeps one entry per PR, per match and per project", () => {
    let prs = data.applyPr(emptyState, { type: "pulls.pr", pr: pr(1) } as never);
    const first = prs.items.get("acme/shop#1");
    prs = data.applyPr(prs, { type: "pulls.pr", pr: pr(2) } as never);
    expect(prs.items.get("acme/shop#1")).toBe(first);
    let matches = data.applyMatch(emptyState, {
      type: "pulls.matches",
      on: "ticket",
      id: "t1",
      repo: "acme/shop",
      prs: [1],
    } as never);
    expect(matches.items.get("ticket:t1")).toEqual({ repo: "acme/shop", prs: [1] });
    matches = data.applyMatch(matches, {
      type: "pulls.matches",
      on: "ticket",
      id: "t1",
      repo: null,
      prs: [],
    } as never);
    expect(matches.ids).toEqual([]);
    const review = { commit: "a".repeat(40), startedAt: "2026-12-14T10:00:00Z" };
    matches = data.applyMatch(matches, {
      type: "pulls.matches",
      on: "session",
      id: "s1",
      repo: "acme/shop",
      prs: [1],
      review,
    } as never);
    expect(matches.items.get("session:s1")).toEqual({ repo: "acme/shop", prs: [1], review });
    const statuses = data.applyStatus(emptyState, {
      type: "pulls.repo",
      status: status(),
    } as never);
    expect(data.applyStatus(statuses, { type: "projects.removed", id: "p1" } as never).ids).toEqual(
      [],
    );
  });
});

describe("the marks", () => {
  it("a session's mark is passive in the tree and a link in its header; it follows events", async () => {
    const { unmount } = render(<SessionPrBadge id="s1" passive />);
    const mark = await screen.findByRole("img", { name: /Pull request #2731 · open/ });
    expect(mark.title).toContain("changes requested");
    expect(screen.queryByRole("link")).toBeNull();
    await send({
      type: "pulls.pr",
      pr: pr(2731, { state: "merged", mergedAt: new Date().toISOString() }),
    });
    expect(screen.getByRole("img").getAttribute("aria-label")).toMatch(/#2731 · merged/);
    unmount();
    render(<SessionPrBadge id="s1" passive={false} />);
    expect((await screen.findByRole("link")).textContent).toContain("#2731");
  });

  it("a ticket page's header chip takes the card chip's combined colour and icon (T-69)", async () => {
    render(<PrHeaderChip id="t1" passive={false} />);
    const chip = await screen.findByRole("button", { name: /Pull request #2731 · open/ });
    expect(chip.textContent).toBe("#2731 open +3");
    expect(chip.className).toContain("bg-status-danger-soft");
    expect(chip.querySelector("[data-icon]")!.getAttribute("data-icon")).toBe("failing");
    fireEvent.focus(chip);
    await waitFor(() =>
      expect(document.querySelector("[data-pr-card]")?.textContent).toContain(
        "Checks: 1 failing · Review: changes requested",
      ),
    );
    expect(chip.getAttribute("aria-label")).toContain(
      "failing: Checks: 1 failing · Review: changes requested; show it",
    );
  });

  it("nothing shows in a ticket page's header when no PR matches", async () => {
    const { container } = render(<PrHeaderChip id="t-none" passive={false} />);
    await waitFor(() => expect(hub.calls.some((c) => c.name === "pulls.forProject")).toBe(true));
    expect(container.textContent).toBe("");
  });

  it("marks no ticket card's foot: its PR is a part placed like any other (T-24)", () => {
    expect(pullsUi.badges?.map((b) => b.on)).toEqual([
      "session",
      "tickets.header",
      "tickets.part:pulls.pr",
    ]);
    expect(pullsUi.badges?.[2]?.Badge).toBe(PrChip);
  });
});

describe("the PR chip on a card and a row (T-24, T-69)", () => {
  const chip = async (props: Partial<Parameters<typeof PrChip>[0]> = {}) => {
    // In a titled row, as a ticket's row in the sidebar.
    render(
      <div title="T-9 Checkout">
        <PrChip id="t1" passive form="full" size="xs" tone="auto" {...props} />
      </div>,
    );
    // The loader reloads for this test: no PR an earlier test's events changed.
    await waitFor(() => expect(data.loadState.get().state).toBe("ready"));
    return screen.findByRole("link");
  };
  const icon = (el: HTMLElement) => el.querySelector<SVGElement>("[data-icon]");
  const now = new Date().toISOString();
  const passing = { state: "passing", failing: 0, running: 0, total: 2 } as const;
  const running = { state: "running", failing: 0, running: 1, total: 2 } as const;

  it("reads the first PR's number and state, +n for more, in its combined colour, why on hover", async () => {
    const el = await chip();
    expect(el.textContent).toBe("#2731 open +3");
    // Failing checks and changes requested: red, with an icon so colour isn't the only signal.
    expect(el.className).toContain("bg-status-danger-soft");
    expect(el.className).toContain("text-xs");
    expect(icon(el)!.dataset.icon).toBe("failing");
    expect(el.querySelector("[data-dot]")).toBeNull();
    // Hover shows the PR's card only: the row's native title stops at the chip (T-120).
    expect(el.closest("[title]")?.getAttribute("title")).toBe("");
    expect(el.getAttribute("aria-label")).toBe(
      "Open pull request #2731 · open · checks failing (1 of 3) · changes requested · +3 more, " +
        "failing: Checks: 1 failing · Review: changes requested, on GitHub",
    );
  });

  it("combines checks and review on an open PR: red, yellow, green", async () => {
    const el = await chip();
    const cases = [
      [{ checks: running, review: "approved" }, "bg-status-warning-soft", "waiting"],
      [{ checks: passing, review: "none" }, "bg-status-warning-soft", "waiting"],
      [{ checks: passing, review: "approved" }, "bg-status-success-soft", "ok"],
      [{ checks: passing, review: "changesRequested" }, "bg-status-danger-soft", "failing"],
      [
        { checks: { ...running, state: "failing", failing: 1 }, review: "approved" },
        "bg-status-danger-soft",
        "failing",
      ],
    ] as const;
    for (const [over, look, status] of cases) {
      await send({ type: "pulls.pr", pr: pr(2731, over as Partial<PrView>) });
      expect(el.textContent).toBe("#2731 open +3");
      expect(el.className).toContain(look);
      expect(icon(el)!.dataset.icon).toBe(status);
    }
  });

  it("keeps a draft outlined in its combined colour; merged and closed keep their own", async () => {
    const el = await chip();
    const cases = [
      [
        { state: "draft", checks: running, review: "none" },
        "border-status-warning",
        "waiting",
        "draft",
      ],
      [
        { state: "draft", checks: passing, review: "approved" },
        "border-status-success",
        "ok",
        "draft",
      ],
      [{ state: "merged", mergedAt: now }, "bg-status-success-soft", "merged", "merged"],
      [{ state: "closed", closedAt: now }, "bg-muted", "closed", "closed"],
    ] as const;
    for (const [over, look, mark, word] of cases) {
      await send({ type: "pulls.pr", pr: pr(2731, over as Partial<PrView>) });
      expect(el.textContent).toBe(`#2731 ${word} +3`);
      expect(el.className).toContain(look);
      if (over.state === "draft") expect(el.className).not.toContain("-soft");
      expect(icon(el)!.dataset.icon).toBe(mark);
    }
  });

  it("an open PR not read yet keeps the open look, with no icon", async () => {
    const el = await chip();
    await send({ type: "pulls.pr", pr: pr(2731, { checks: null, review: null }) });
    expect(el.className).toContain("bg-status-info-soft");
    expect(icon(el)).toBeNull();
    expect(el.getAttribute("aria-label")).toBe(
      "Open pull request #2731 · open · +3 more, on GitHub",
    );
  });

  it("keeps a tone the layout picks, the icon still saying the status", async () => {
    const el = await chip({ tone: "neutral", size: "sm" });
    expect(el.className).toContain("bg-status-neutral-soft");
    expect(el.className).not.toContain("danger");
    expect(el.className).toContain("text-sm");
    expect(icon(el)!.dataset.icon).toBe("failing");
  });

  it("shrinks to its icon and number in a narrow row", async () => {
    const el = await chip({ form: "compact" });
    expect(el.textContent).toBe("#2731");
    expect(icon(el)!.dataset.icon).toBe("failing");
  });

  it("opens the PR in a new tab without opening the ticket", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const card = vi.fn();
    render(
      <div role="button" onClick={card}>
        <PrChip id="t1" passive form="full" size="xs" tone="auto" />
      </div>,
    );
    fireEvent.click(await screen.findByRole("link"));
    expect(open).toHaveBeenCalledWith(
      "https://github.com/acme/shop/pull/2731",
      "_blank",
      "noopener,noreferrer",
    );
    expect(card).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("says its whole line as words for the card's tooltip, and opens only a web address", async () => {
    render(<PrChip id="t1" passive form="words" />);
    await waitFor(() =>
      expect(document.body.textContent).toBe(
        "Pull request #2731 · open · checks failing (1 of 3) · changes requested · +3 more, " +
          "failing: Checks: 1 failing · Review: changes requested",
      ),
    );
    await send({ type: "pulls.pr", pr: pr(2731, { url: "javascript:alert(1)" }) });
    expect(document.body.textContent).toBe("");
  });

  it("draws nothing for a ticket no PR matches", async () => {
    const { container } = render(<PrChip id="t-none" passive form="full" size="xs" tone="auto" />);
    await waitFor(() => expect(hub.calls.some((c) => c.name === "pulls.forProject")).toBe(true));
    expect(container.textContent).toBe("");
  });
});

describe("the PR chip's hover card (T-69)", () => {
  const card = () => document.querySelector<HTMLElement>("[data-pr-card]");
  const check = (name: string, outcome: string) => ({ id: name, name, outcome });

  it("opens on focus, says the PR from dev-hub's copy, then reviewers and failing checks", async () => {
    let answer!: (d: unknown) => void;
    hub.detail = new Promise((resolve) => (answer = resolve));
    render(<PrChip id="t1" passive form="full" size="xs" tone="auto" />);
    await waitFor(() => expect(data.loadState.get().state).toBe("ready"));
    const chip = await screen.findByRole("link");
    expect(chip.tabIndex).toBe(0);
    await send({
      type: "pulls.pr",
      pr: pr(2731, { title: "<img src=x onerror=alert(1)> Keys", author: "<b>bob</b>" }),
    });
    fireEvent.focus(chip);
    await waitFor(() => expect(card()).toBeTruthy());
    expect(chip.getAttribute("aria-describedby")).toBe(card()!.id);
    const text = card()!.textContent!;
    expect(text).toContain("#2731 <img src=x onerror=alert(1)> Keys");
    expect(text).toContain("Open · by <b>bob</b>");
    expect(text).toContain("main ← eng-1-2731");
    expect(text).toMatch(/Updated .+ ago/);
    expect(text).toContain("Checks: 1 failing · Review: changes requested");
    expect(text).toContain("1 failing · 3 in all");
    expect(text).toContain("Reading reviewers and checks…");
    // GitHub's words are text only: no element comes from them.
    expect(card()!.querySelector("img, b")).toBeNull();
    await act(async () =>
      answer({
        pr: {
          reviewers: [
            { name: "bob", team: false, state: "changesRequested", asked: false },
            { name: "cy", team: false, state: "approved", asked: true },
            { name: "ann", team: false, state: "commented", asked: false },
            { name: "dee", team: false, state: "pending", asked: false },
            { name: "web", team: true, state: "requested", asked: true },
          ],
        },
        checks: [
          check("<i>test</i>", "failing"),
          check("lint", "failing"),
          check("deploy", "running"),
          check("build", "passing"),
          check("docs", "skipped"),
        ],
      }),
    );
    const after = card()!.textContent!;
    expect(after).not.toContain("Reading");
    expect(after).toContain("2 failing · 1 running · 1 passing · 1 skipped");
    expect(after).toContain("Failing: <i>test</i>, lint");
    const rows = [...card()!.querySelectorAll("[data-reviewer]")].map((r) => r.textContent);
    expect(rows).toEqual([
      "bobchanges requested",
      "cyapproved, asked again",
      "anncommented",
      "deepending",
      "web (team)review requested",
    ]);
    expect(card()!.querySelector("i")).toBeNull();
  });

  it("says so when there are no reviewers, or the read fails; merged says when", async () => {
    hub.detail = Promise.resolve({ pr: { reviewers: [] }, checks: [] });
    render(<PrChip id="t1" passive form="full" size="xs" tone="auto" />);
    await waitFor(() => expect(data.loadState.get().state).toBe("ready"));
    const chip = await screen.findByRole("link");
    fireEvent.focus(chip);
    await waitFor(() => expect(card()?.textContent).toContain("No reviewers yet"));
    fireEvent.blur(chip);
    await waitFor(() => expect(card()).toBeNull());
    hub.detail = Promise.reject(new Error("GitHub can't be read"));
    hub.detail.catch(() => {});
    forgetDetails();
    await send({
      type: "pulls.pr",
      pr: pr(2731, { state: "merged", mergedAt: new Date().toISOString() }),
    });
    fireEvent.focus(chip);
    await waitFor(() => expect(card()?.textContent).toContain("Open this card again to retry."));
    expect(card()!.textContent).toContain("Merged just now");
    expect(card()!.textContent).not.toContain("Review:");
  });

  it("Enter opens the PR, and no key or click in the card reaches the ticket's card", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const keys = vi.fn();
    const card = vi.fn();
    render(
      <div
        role="button"
        onKeyDown={keys}
        onClick={card}
        onPointerDown={card}
        onContextMenu={card}
        onDoubleClick={card}
      >
        <PrChip id="t1" passive form="full" size="xs" tone="auto" />
      </div>,
    );
    const chip = await screen.findByRole("link");
    const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    chip.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(true);
    fireEvent.focus(chip);
    const hover = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-pr-card]");
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(hover);
    fireEvent.pointerDown(hover);
    fireEvent.contextMenu(hover);
    fireEvent.doubleClick(hover);
    fireEvent.keyDown(hover, { key: "Enter" });
    expect(card).not.toHaveBeenCalled();
    fireEvent.keyDown(chip, { key: "Enter" });
    expect(open).toHaveBeenCalledWith(
      "https://github.com/acme/shop/pull/2731",
      "_blank",
      "noopener,noreferrer",
    );
    expect(keys).not.toHaveBeenCalled();
    open.mockRestore();
  });
});

describe("the project's GitHub part", () => {
  it("shows the repo, the account and its source, the budget, and Check now's refusal", async () => {
    render(<ProjectGitHub project="p1" />);
    expect(await screen.findByText("acme/shop")).toBeTruthy();
    expect(screen.getByText("from GITHUB_TOKEN")).toBeTruthy();
    expect(screen.getByText("4,321 points left")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/checked 3 s ago/);
  });

  it("says what to do when gh isn't signed in, or the folder has no repo", async () => {
    hub.forProject = {
      ...hub.forProject,
      status: status({
        state: "signedOut",
        message: "gh isn't signed in. Run `gh auth login` in a terminal.",
      }),
    };
    render(<ProjectGitHub project="p1" />);
    expect(await screen.findByText(/Run `gh auth login`/)).toBeTruthy();
    await send({
      type: "pulls.repo",
      status: status({
        state: "noRemote",
        repo: null,
        message: "No GitHub remote in this folder.",
      }),
    });
    expect(await screen.findByText("No GitHub remote in this folder.")).toBeTruthy();
  });
});
