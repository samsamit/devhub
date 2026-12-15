// @vitest-environment happy-dom
// "Review in a session" (docs/specs/pr-session.md 6): from the menus and the PR's page to the
// session, the sessions already there, and what a refusal offers, on verbs faked here.

import { layoutStore, type HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { CODE_FAILED, type PrView } from "../match.ts";

const HEAD = "a".repeat(40);
const hub = vi.hoisted(() => ({
  starts: [] as any[],
  fail: "",
  matches: [] as object[],
  features: [{ name: "workspaces" }],
  projects: [] as object[],
  /** What pulls.startSession waits for before it answers. */
  gate: Promise.resolve() as Promise<unknown>,
  listeners: new Set<(e: HubEvent) => void>(),
}));

const pr: PrView = {
  repo: "acme/shop",
  number: 12,
  title: "Fix the total",
  url: "https://github.com/acme/shop/pull/12",
  state: "open",
  headBranch: "t-1-total",
  baseBranch: "main",
  author: "dana",
  updatedAt: "2026-12-14T10:00:00Z",
  mergedAt: null,
  closedAt: null,
  checks: null,
  review: null,
  attention: "reviewRequested",
};

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    // Sessions draws the chip; here its id stands for it.
    Mention: ({ target }: { target: string }) => <span>{`session ${target}`}</span>,
    callVerb: async (name: string, input: any) => {
      if (name === "projects.list") return { projects: hub.projects };
      if (name === "hub.features") return { features: hub.features };
      if (name === "pulls.needsYou") {
        return { projects: [{ id: "p2", name: "shop", prs: [{ ...pr, ticket: null }] }] };
      }
      if (name === "pulls.forProject") {
        return {
          status: { projectId: input.projectId, repo: "acme/shop", state: "ok" },
          prs: [pr],
          // The ticket is in the last project on the repo.
          matches:
            input.projectId === "p1" && hub.projects.length > 1
              ? []
              : [{ on: "ticket", id: "t1", prs: [12] }, ...hub.matches],
          matched: [],
        };
      }
      if (name === "pulls.pullRequest") {
        return {
          pr: {
            ...pr,
            author: null,
            createdAt: pr.updatedAt,
            headOid: HEAD,
            mergeable: "mergeable",
            mergeState: "CLEAN",
            reviewers: [],
            review: "none",
            checks: "none",
            additions: 1,
            deletions: 1,
            changedFiles: 1,
            commitCount: 1,
          },
          body: "",
          timeline: [],
          threads: [],
          commits: [],
          checks: [],
          capped: [],
          readAt: pr.updatedAt,
          stale: null,
        };
      }
      if (name === "pulls.startSession") {
        hub.starts.push(input);
        await hub.gate;
        if (hub.fail && input.checkout) throw new Error(hub.fail);
        return { session: { id: "new" } };
      }
      return {};
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { forgetDetails } = await import("./detail-data.ts");
const { PrChip } = await import("./chip.tsx");
const { NeedsYouPrs } = await import("./needs-you.tsx");
const { PrPage } = await import("./pages.tsx");
const { PrCard } = await import("./pr-card.tsx");
const { default: pullsUi } = await import("./index.tsx");
const { TooltipProvider } = await import("@dev-hub/core/ui");

/** What pulls keeps on the page whatever is shown: the dialog's host. */
const Background = () => pullsUi.background!.map((Part, i) => <Part key={i} />);

beforeEach(() => {
  hub.projects = [{ id: "p1", name: "shop" }];
  hub.gate = Promise.resolve();
  hub.starts = [];
  hub.fail = "";
  hub.matches = [];
  hub.features = [{ name: "workspaces" }];
  forgetDetails();
  layoutStore.closeView("center");
  layoutStore.closeView("right");
});
afterEach(cleanup);

const views = () => layoutStore.getState().views;
const page = async (pane: "center" | "right" = "center") => {
  layoutStore.openView({ kind: "pulls.pr", params: { repo: "acme/shop", number: "12" } }, pane);
  render(
    <TooltipProvider>
      <PrPage params={{ repo: "acme/shop", number: "12" }} />
      <Background />
    </TooltipProvider>,
  );
  const button = await screen.findByRole("button", { name: "Review in a session" });
  act(() => button.focus());
  fireEvent.click(button);
  return within(await screen.findByRole("dialog"));
};

it("starts a session from the PR's page with the person's message, beside the PR", async () => {
  const dialog = await page();
  expect(dialog.getByText("Fix the total")).toBeTruthy();
  expect(await dialog.findByText(/worktrees\/pr-12-aaaaaaa/)).toBeTruthy();
  const message = dialog.getByLabelText<HTMLTextAreaElement>("Your message");
  expect(message.value).toBe("Review this PR.");
  fireEvent.change(message, { target: { value: "Look at rounding" } });
  fireEvent.click(dialog.getByRole("button", { name: "Start session" }));
  await waitFor(() => expect(views().right).toEqual({ kind: "session", params: { id: "new" } }));
  expect(views().center?.kind).toBe("pulls.pr");
  expect(hub.starts).toEqual([
    { projectId: "p1", number: 12, prompt: "Look at rounding", checkout: true },
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("starts in the center from a PR on the right", async () => {
  const dialog = await page("right");
  fireEvent.click(dialog.getByRole("button", { name: "Start session" }));
  await waitFor(() => expect(views().center?.params.id).toBe("new"));
  expect(views().right?.kind).toBe("pulls.pr");
});

const review = (id: string, commit: string, day: number) => ({
  on: "session",
  id,
  prs: [12],
  review: { commit, startedAt: `2026-12-${day}T10:00:00Z` },
});
const filled = (el: HTMLElement) => el.getAttribute("data-variant") === "default";

it("offers the sessions on the PR first, the newest review of it as it is now before all", async () => {
  hub.matches = [
    { on: "session", id: "branch", prs: [12], review: null },
    review("old", "b".repeat(40), 12),
    review("now", HEAD, 14),
    review("older", "c".repeat(40), 10),
    { on: "session", id: "other", prs: [13], review: null },
  ];
  const dialog = await page();
  expect((await dialog.findAllByRole("listitem")).length).toBe(3);
  fireEvent.click(dialog.getByRole("button", { name: "1 more" }));
  const rows = dialog.getAllByRole("listitem");
  expect(rows.map((r) => r.textContent)).toEqual([
    expect.stringMatching(/^session nowReviewing it, started .*agoOpen$/),
    expect.stringMatching(/^session old.*new commits since/),
    expect.stringMatching(/^session older/),
    expect.stringMatching(/^session branchWorks on its branch/),
  ]);
  const opens = dialog.getAllByRole("button", { name: /^Open the session/ });
  expect(opens.map(filled)).toEqual([true, false, false, false]);
  expect(filled(dialog.getByRole("button", { name: "Start a new session" }))).toBe(false);
  fireEvent.click(opens[1]!);
  expect(views().right).toEqual({ kind: "session", params: { id: "old" } });
  expect(hub.starts).toEqual([]);
  // The page names them too.
  const listed = screen.getByRole("group", { name: "Sessions on this pull request" });
  expect(listed.textContent).toContain("session now");
});

it("puts starting one first while the only session is the one on the PR's branch", async () => {
  hub.matches = [{ on: "session", id: "branch", prs: [12], review: null }];
  const dialog = await page();
  expect(filled(await dialog.findByRole("button", { name: /^Open the session/ }))).toBe(false);
  expect(filled(dialog.getByRole("button", { name: "Start a new session" }))).toBe(true);
  expect(document.activeElement?.tagName).toBe("TEXTAREA");
});

it("starts one session however often it is pressed, and can be put away meanwhile", async () => {
  let answer = () => {};
  hub.gate = new Promise<void>((done) => (answer = done));
  let dialog = await page();
  const start = dialog.getByRole("button", { name: "Start session" });
  fireEvent.click(start);
  fireEvent.submit(start.closest("form")!);
  fireEvent.click(await dialog.findByRole("button", { name: "Hide" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  // Opened again it is the same start.
  fireEvent.click(screen.getByRole("button", { name: "Review in a session" }));
  dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Hide" }));
  await act(async () => answer());
  expect(hub.starts).toHaveLength(1);
  // Put away, it takes over no pane.
  expect(views().right).toBeNull();
});

it("comes back with a refusal when it was put away", async () => {
  let answer = () => {};
  hub.gate = new Promise<void>((done) => (answer = done));
  hub.fail = `${CODE_FAILED}: no ${"d".repeat(40)}`;
  const dialog = await page();
  fireEvent.change(dialog.getByLabelText("Your message"), { target: { value: "Mine" } });
  fireEvent.click(dialog.getByRole("button", { name: "Start session" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Hide" }));
  await act(async () => answer());
  const again = within(await screen.findByRole("dialog"));
  expect(again.getByRole("alert").textContent).toContain("No ddddddd.");
  expect(again.getByLabelText<HTMLTextAreaElement>("Your message").value).toBe("Mine");
  expect(again.getByRole("button", { name: "Try again" })).toBeTruthy();
});

it("asks for the project when two visible ones are on the repo and none is known", async () => {
  hub.projects = [
    { id: "p1", name: "shop" },
    { id: "p2", name: "shop again" },
    { id: "p3", name: "old", hidden: true },
  ];
  const dialog = await page();
  const picker = await dialog.findByLabelText<HTMLSelectElement>("Project");
  await waitFor(() =>
    expect([...picker.options].map((o) => o.text)).toEqual(["shop", "shop again"]),
  );
  fireEvent.change(picker, { target: { value: "p2" } });
  fireEvent.click(dialog.getByRole("button", { name: "Start session" }));
  await waitFor(() => expect(hub.starts).toMatchObject([{ projectId: "p2" }]));
});

it("keeps a refusal in the dialog, and starts without the code when only that failed", async () => {
  hub.fail = `${CODE_FAILED}: no network`;
  const dialog = await page();
  fireEvent.click(dialog.getByRole("button", { name: "Start session" }));
  expect((await dialog.findByRole("alert")).textContent).toContain("No network");
  fireEvent.click(dialog.getByRole("button", { name: "Start without the code" }));
  await waitFor(() => expect(views().right?.params.id).toBe("new"));
  expect(hub.starts.map((s) => s.checkout)).toEqual([true, false]);
});

it("offers no start without the code when something else failed", async () => {
  hub.fail = "GitHub said no";
  const dialog = await page();
  fireEvent.click(dialog.getByRole("button", { name: "Start session" }));
  expect((await dialog.findByRole("alert")).textContent).toContain("GitHub said no");
  expect(dialog.queryByRole("button", { name: "Start without the code" })).toBeNull();
});

it("says the code is read from GitHub while Workspaces is off", async () => {
  hub.features = [];
  const dialog = await page();
  expect(await dialog.findByText(/with Workspaces on, from files on disk/)).toBeTruthy();
});

it("starts on the message, and gives focus back to what opened it", async () => {
  const dialog = await page();
  expect(document.activeElement).toBe(dialog.getByLabelText("Your message"));
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Review in a session" }),
    ),
  );
});

it("opens from a right-click on a ticket's chip, in the ticket's project; the card never hears", async () => {
  hub.projects = [
    { id: "p1", name: "shop" },
    { id: "p2", name: "shop again" },
  ];
  const card = vi.fn();
  render(
    <>
      <div onClick={card} onPointerDown={card} onKeyDown={card} role="presentation">
        <PrChip id="t1" passive />
      </div>
      <Background />
    </>,
  );
  const chip = await screen.findByRole("link");
  const hoverCard = () => document.querySelector("[data-pr-card]");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const wait = () => act(async () => void vi.advanceTimersByTime(400));
  try {
    fireEvent.focus(chip);
    await wait();
    expect(hoverCard()).not.toBeNull();
    // It would cover the menu.
    fireEvent.contextMenu(chip);
    await wait();
    expect(hoverCard()).toBeNull();
    const item = screen.getByRole("menuitem", { name: /Review in a session/ });
    fireEvent.pointerDown(item);
    fireEvent.keyDown(item, { key: "Shift" });
    fireEvent.click(item);
    await wait();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await wait();
    expect(document.activeElement).toBe(chip);
    expect(hoverCard()).toBeNull();
  } finally {
    vi.useRealTimers();
  }
  expect(card).not.toHaveBeenCalled();
  fireEvent.contextMenu(chip);
  fireEvent.click(await screen.findByRole("menuitem", { name: /Review in a session/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Start session" }));
  await waitFor(() => expect(views().center?.params.id).toBe("new"));
  expect(hub.starts).toMatchObject([{ projectId: "p2" }]);
});

it.each([
  ["a Needs you row", <NeedsYouPrs />],
  ["a list's card", <PrCard pr={pr} projectId="p2" onOpen={() => {}} />],
])("opens from %s's menu, for its project, and gives the row its focus back", async (_, row) => {
  render(
    <>
      {row}
      <Background />
    </>,
  );
  const open = async () => {
    const more = await screen.findByRole("button", { name: "Actions for #12" });
    act(() => more.focus());
    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Review in a session/ }));
    return within(await screen.findByRole("dialog"));
  };
  fireEvent.click((await open()).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement?.textContent).toContain("#12 Fix the total"));
  fireEvent.click((await open()).getByRole("button", { name: "Start session" }));
  await waitFor(() => expect(hub.starts).toMatchObject([{ projectId: "p2", number: 12 }]));
});
