// @vitest-environment happy-dom
// The ticket page's Pull request tab (docs/specs/ticket-page.md 6): shown while the ticket has
// a PR, a picker with several, the PR's header and sub-tabs on a detail faked here, a reload
// when pulls' copy of the PR changes, and GitHub's text shown safely.

import type { HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { PrDetail } from "../detail-types.ts";
import type { PrView } from "../match.ts";
import { COLUMN } from "./parts.tsx";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  details: {} as Record<number, unknown>,
  files: {} as unknown,
  proposals: [] as object[],
  writeFail: "",
  fail: "",
  listeners: new Set<(e: HubEvent) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (name === "projects.list") return { projects: [{ id: "p1" }] };
      if (name === "pulls.forProject") return forProject();
      if (name === "pulls.pullRequest") {
        if (hub.fail) throw new Error(hub.fail);
        return hub.details[input.number];
      }
      if (name === "pulls.pullRequestFiles") return hub.files;
      if (name === "pulls.proposals") return { proposals: hub.proposals };
      if (name.startsWith("pulls.") && hub.writeFail) throw new Error(hub.writeFail);
      if (
        [
          "pulls.comment",
          "pulls.reply",
          "pulls.resolveThread",
          "pulls.review",
          "pulls.merge",
        ].includes(name)
      ) {
        return { url: null };
      }
      return {};
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

// A diff renders once it comes near the view: here, at once.
const near = vi.hoisted(() => ({ now: true, waiting: [] as (() => void)[] }));
class Near {
  seen: (e: { isIntersecting: boolean }[]) => void;
  constructor(seen: (e: { isIntersecting: boolean }[]) => void) {
    this.seen = seen;
  }
  observe() {
    if (near.now) this.seen([{ isIntersecting: true }]);
    else near.waiting.push(() => this.seen([{ isIntersecting: true }]));
  }
  disconnect() {}
}
vi.stubGlobal("IntersectionObserver", Near);

const data = await import("./data.ts");
const { forgetDetails } = await import("./detail-data.ts");
const { PrPanel, useHasPr, PrHeaderChip, PR_TAB } = await import("./tab.tsx");
const { useItemTab } = await import("@dev-hub/core/client");
const { fileTree, treeOf } = await import("./files.tsx");
const { PrPage } = await import("./pages.tsx");
const { TooltipProvider } = await import("@dev-hub/core/ui");

const at = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

function view(number: number, over: Partial<PrView> = {}): PrView {
  return {
    repo: "acme/shop",
    number,
    title: `PR ${number}`,
    url: `https://github.com/acme/shop/pull/${number}`,
    state: "open",
    headBranch: `t-1-${number}`,
    baseBranch: "main",
    author: "bob",
    updatedAt: at(1),
    mergedAt: null,
    closedAt: null,
    checks: { state: "failing", failing: 1, running: 0, total: 2 },
    review: "changesRequested",
    attention: "none",
    ...over,
  };
}

function forProject() {
  return {
    status: {
      projectId: "p1",
      repo: "acme/shop",
      remote: "origin",
      state: "ok",
      message: null,
      account: "ann",
      accountSource: null,
      checkedAt: at(0),
      nextCheckAt: null,
      budget: null,
      watched: true,
      indexed: true,
    },
    prs: [view(12), view(9, { state: "merged", mergedAt: at(30) })],
    matches: [{ on: "ticket", id: "t1", prs: [12, 9] }],
    matched: [view(12), view(9, { state: "merged", mergedAt: at(30) })],
  };
}

function detail(number: number, over: Partial<PrDetail> = {}): PrDetail {
  const ann = { login: "ann", url: "https://github.com/ann" };
  const bob = { login: "bob", url: "https://github.com/bob" };
  return {
    pr: {
      repo: "acme/shop",
      number,
      title: `PR ${number}`,
      url: `https://github.com/acme/shop/pull/${number}`,
      state: "open",
      author: ann,
      baseBranch: "main",
      headBranch: `t-1-${number}`,
      createdAt: at(5),
      updatedAt: at(1),
      mergedAt: null,
      closedAt: null,
      mergeable: "mergeable",
      headOid: "b".repeat(40),
      mergeState: "blocked",
      review: "changesRequested",
      reviewers: [{ name: "bob", team: false, state: "changesRequested", asked: false }],
      checks: "failing",
      additions: 40,
      deletions: 3,
      changedFiles: 2,
      commitCount: 2,
    },
    body:
      "Adds **keys**.\n\n<img src=x onerror=alert(1)><script>alert(1)</script>\n\n" +
      "[bad](javascript:alert(1)) [plain](http://evil.example/x) [mail](mailto:a@b.c) " +
      "[ours](/api/verbs/hub.features) ![pic](/api/x) ![remote](http://evil.example/p.png) " +
      "devhub:ticket/T-1 [chip](devhub:ticket/T-1)\n\n```\n" +
      "line\n".repeat(60) +
      "```",
    timeline: [
      {
        kind: "comment",
        id: "c1",
        at: at(4),
        author: bob,
        body: "Looks close",
        url: "https://github.com/c1",
      },
      { kind: "commits", id: "k1", at: at(3), author: ann, oids: ["aaaaaaa1", "bbbbbbb2"] },
      {
        kind: "review",
        id: "r1",
        at: at(2),
        author: bob,
        state: "changesRequested",
        body: "",
        url: "https://github.com/r1",
        threads: ["th1", "th2"],
      },
    ],
    threads: [
      {
        id: "th1",
        path: "src/keys.ts",
        line: 14,
        startLine: null,
        originalLine: 14,
        side: "right",
        resolved: false,
        outdated: false,
        resolvedBy: null,
        diffHunk: "@@ -10,3 +10,5 @@\n const a = 1;\n-old();\n+store(key);",
        comments: [
          {
            id: "tc1",
            author: bob,
            body: "Store it for 24h",
            createdAt: at(2),
            url: "https://github.com/tc1",
          },
        ],
        moreComments: false,
      },
      {
        id: "th2",
        path: "src/old.ts",
        line: null,
        startLine: null,
        originalLine: 3,
        side: "right",
        resolved: true,
        outdated: true,
        resolvedBy: ann,
        diffHunk: "@@ -1 +1 @@\n+x",
        comments: [
          {
            id: "tc2",
            author: bob,
            body: "Fixed already",
            createdAt: at(2),
            url: "https://github.com/tc2",
          },
        ],
        moreComments: false,
      },
    ],
    commits: [
      {
        oid: "aaaaaaa1",
        short: "aaaaaaa",
        headline: "Add keys",
        body: "",
        author: { name: "Ann", login: "ann" },
        at: at(3),
        url: "https://github.com/acme/shop/commit/aaaaaaa1",
        checks: "passing",
      },
      {
        oid: "bbbbbbb2",
        short: "bbbbbbb",
        headline: "Store keys",
        body: "",
        author: { name: "Ann", login: null },
        at: at(3),
        url: "javascript:alert(1)",
        checks: "failing",
      },
    ],
    checks: [
      {
        id: "x1",
        type: "run",
        name: "test",
        workflow: "CI",
        outcome: "failing",
        conclusion: "failure",
        startedAt: at(1),
        completedAt: new Date(Date.parse(at(1)) + 72_000).toISOString(),
        url: "https://github.com/acme/shop/actions/runs/1",
        description: null,
        failedStep: { number: 4, name: "Run pnpm test", status: "done", conclusion: "failure" },
      },
      {
        id: "x2",
        type: "run",
        name: "lint",
        workflow: "CI",
        outcome: "passing",
        conclusion: "success",
        startedAt: at(1),
        completedAt: at(1),
        url: null,
        description: null,
        failedStep: null,
      },
    ],
    capped: [],
    readAt: at(0),
    stale: null,
    ...over,
  };
}

const send = async (event: object) => {
  await act(async () => {
    for (const l of hub.listeners) l(event as HubEvent);
    data.prStore.flush();
    data.matchStore.flush();
  });
};

/** happy-dom lays nothing out: a pane this wide, its handle 16px, its panels their share of the rest, side by side. */
function layOut(width: number) {
  const pane = { width, restore: () => [inner, outer, left].forEach((spy) => spy.mockRestore()) };
  const inner = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockImplementation(() => pane.width);
  const outer = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.getAttribute("role") === "separator") return 16;
    return (Number(this.style.flexGrow || 100) / 100) * (pane.width - 16);
  });
  // Side by side, in their order.
  const left = vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return [...(this.parentElement?.children ?? [])].indexOf(this);
  });
  return pane;
}

beforeEach(() => {
  hub.calls = [];
  hub.fail = "";
  hub.writeFail = "";
  hub.proposals = [];
  fileTree.change({ width: 224, collapsed: false });
  hub.details = { 12: detail(12), 9: detail(9, { pr: { ...detail(9).pr, state: "merged" } }) };
  forgetDetails();
  hub.files = {
    files: [
      {
        path: "src/keys.ts",
        previousPath: null,
        status: "modified",
        additions: 2,
        deletions: 1,
        patch: "@@ -12,3 +12,4 @@\n const a = 1;\n-old();\n+store(key);\n+done();",
      },
      {
        path: "src/old.ts",
        previousPath: "src/older.ts",
        status: "renamed",
        additions: 1,
        deletions: 0,
        patch: "@@ -1 +1,2 @@\n x\n+y",
      },
      {
        path: "assets/logo.png",
        previousPath: null,
        status: "added",
        additions: 0,
        deletions: 0,
        patch: null,
      },
    ],
    capped: false,
    readAt: at(0),
    stale: null,
  };
});
afterEach(cleanup);

const reads = () => hub.calls.filter((c) => c.name === "pulls.pullRequest");

describe("the Pull request tab", () => {
  it("shows while the ticket has a PR", async () => {
    function Probe({ id }: { id: string }) {
      return <p>{useHasPr(id) ? "shown" : "hidden"}</p>;
    }
    render(
      <>
        <Probe id="t1" />
        <Probe id="t-none" />
      </>,
    );
    await waitFor(() => expect(screen.getByText("shown")).toBeTruthy());
    expect(screen.getByText("hidden")).toBeTruthy();
  });

  it("the header's chip opens the tab", async () => {
    function Open() {
      return <p>tab: {useItemTab("ticket", "t1") ?? "none"}</p>;
    }
    render(
      <>
        <PrHeaderChip id="t1" passive={false} />
        <Open />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Pull request #12 · open/ }));
    expect(screen.getByText(`tab: ${PR_TAB}`)).toBeTruthy();
  });

  it("reads the first PR, shows its header and conversation, and offers the others in a picker", async () => {
    render(<PrPanel id="t1" pane="center" />);
    expect(await screen.findByRole("heading", { name: /PR 12/ })).toBeTruthy();
    expect(reads()[0]?.input).toEqual({ projectId: "p1", number: 12 });
    expect(screen.getByText("Checks failing (1 failed)")).toBeTruthy();
    expect(screen.getByText("Changes requested")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open on GitHub/ }).getAttribute("href")).toBe(
      "https://github.com/acme/shop/pull/12",
    );
    // The timeline: a comment, the commits pushed, the review with its threads.
    expect(screen.getByText("Looks close")).toBeTruthy();
    expect(screen.getByText(/pushed 2 commits/)).toBeTruthy();
    expect(screen.getByText("requested changes")).toBeTruthy();
    const open = screen.getByRole("article", { name: "Review thread on src/keys.ts:14" });
    expect(within(open).getByText("Store it for 24h")).toBeTruthy();
    expect(within(open).getByText("store(key);")).toBeTruthy();
    // A resolved thread folds: its comments show once unfolded.
    expect(screen.queryByText("Fixed already")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Show the resolved thread on src\/old.ts:3/ }),
    );
    expect(screen.getByText("Fixed already")).toBeTruthy();
    // The picker: the merged one.
    fireEvent.change(screen.getByRole("combobox", { name: "Pull request" }), {
      target: { value: "9" },
    });
    expect(await screen.findByRole("heading", { name: /PR 9/ })).toBeTruthy();
    expect(reads().at(-1)?.input).toEqual({ projectId: "p1", number: 9 });
  });

  it("shows GitHub's text safely: no HTML, no script links, no dev-hub mentions", async () => {
    const { container } = render(<PrPanel id="t1" pane="center" />);
    await screen.findByRole("heading", { name: /PR 12/ });
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    for (const a of container.querySelectorAll("a")) {
      expect(a.getAttribute("href") ?? "").toMatch(/^https:\/\//);
    }
    for (const text of ["bad", "plain", "mail", "ours", "chip"]) {
      expect(screen.getByText(text).closest("a")).toBeNull();
    }
    expect(screen.getByText(/Image: pic/).querySelector("a")).toBeNull();
    expect(screen.getByText(/Image: remote/).querySelector("a")).toBeNull();
  });

  it("scrolls in no place of its own: code grows, only sideways may it scroll", async () => {
    const { container } = render(<PrPanel id="t1" pane="center" />);
    await screen.findByRole("heading", { name: /PR 12/ });
    const own = [...container.querySelectorAll<HTMLElement>("*")].filter(
      (e) =>
        /(^|\s)(overflow-y-auto|overflow-auto|overflow-y-scroll|max-h-)/.test(e.className) &&
        !e.className.includes("overflow-y-hidden"),
    );
    expect(own.map((e) => e.className)).toEqual([]);
  });

  it("lists commits and checks, failed first with the failing step and its log", async () => {
    render(<PrPanel id="t1" pane="center" />);
    await screen.findByRole("heading", { name: /PR 12/ });
    const tab = (name: RegExp) => {
      const t = screen.getByRole("tab", { name });
      fireEvent.mouseDown(t, { button: 0 });
    };
    tab(/^Commits/);
    expect(screen.getByText("Add keys")).toBeTruthy();
    expect(screen.getByRole("link", { name: "aaaaaaa" })).toBeTruthy();
    // A commit whose URL isn't https shows its sha as text.
    expect(screen.getByText("bbbbbbb").closest("a")).toBeNull();
    tab(/^Checks/);
    const lines = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(lines[0]).toContain("test");
    expect(lines[0]).toContain("Failed in 1m 12s");
    expect(screen.getByText("Run pnpm test")).toBeTruthy();
    expect(screen.getByRole("link", { name: "test: open its log on GitHub" })).toBeTruthy();
  });

  it("reads again when pulls' copy of the PR changes, and keeps the shown detail on a failed read", async () => {
    render(<PrPanel id="t1" pane="center" />);
    await screen.findByRole("heading", { name: /PR 12/ });
    const before = reads().length;
    hub.details[12] = detail(12, { body: "Now with tests" });
    await send({ type: "pulls.pr", pr: view(12, { updatedAt: at(0) }) });
    expect(await screen.findByText("Now with tests")).toBeTruthy();
    expect(reads().length).toBe(before + 1);
    hub.fail = "GitHub couldn't be read";
    fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Now with tests")).toBeTruthy();
  });

  it("says so when no project pushes to the repo any more", async () => {
    render(<PrPanel id="t1" pane="center" />);
    await screen.findByRole("heading", { name: /PR 12/ });
    await act(async () => {
      for (const l of hub.listeners) l({ type: "projects.removed", id: "p1" } as never);
      data.statusStore.flush();
    });
    expect(await screen.findByText(/No project here pushes to acme\/shop/)).toBeTruthy();
  });

  it("says when the PR didn't load, with Retry", async () => {
    hub.fail = "gh isn't signed in";
    render(<PrPanel id="t1" pane="center" />);
    expect(await screen.findByText("The pull request didn't load")).toBeTruthy();
    hub.fail = "";
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: /PR 12/ })).toBeTruthy();
  });

  it("shows the files changed: a tree, diffs with threads on their lines, unified or split", async () => {
    const { container } = render(<PrPanel id="t1" pane="center" />);
    await screen.findByRole("heading", { name: /PR 12/ });
    fireEvent.mouseDown(screen.getByRole("tab", { name: /^Files changed/ }), { button: 0 });
    const tree = await screen.findByRole("navigation", { name: "Files" });
    expect(within(tree).getByText("keys.ts")).toBeTruthy();
    expect(within(tree).getByText("logo.png")).toBeTruthy();
    expect(reads().length).toBeGreaterThan(0);
    expect(hub.calls.some((c) => c.name === "pulls.pullRequestFiles")).toBe(true);
    const keys = screen.getByRole("article", { name: "src/keys.ts" });
    // The open thread on new line 14 shows under it, without its hunk again.
    const thread = within(keys).getByRole("article", { name: "Review thread on src/keys.ts:14" });
    expect(within(thread).getByText("Store it for 24h")).toBeTruthy();
    expect(within(keys).getAllByText(/store\(key\);/)).toHaveLength(1);
    // The outdated thread on src/old.ts shows at the file's top.
    const old = screen.getByRole("article", { name: "src/old.ts" });
    expect(within(old).getByText("On lines this diff doesn't show:")).toBeTruthy();
    expect(within(old).getByText("src/older.ts →")).toBeTruthy();
    expect(screen.getByText(/a binary file, or too large/)).toBeTruthy();
    // Split: old and new beside each other.
    fireEvent.click(screen.getByRole("radio", { name: "Split" }));
    expect(within(keys).getByText("− old();")).toBeTruthy();
    expect(within(keys).getByText("+ store(key);")).toBeTruthy();
    // Nothing in it scrolls on its own: on a narrow pane the tree doesn't either.
    const own = [...container.querySelectorAll<HTMLElement>("*")].filter((e) =>
      /(^|[\s:])(overflow-y-auto|overflow-auto|overflow-y-scroll|max-h-)/.test(e.className),
    );
    expect(own).toEqual([]);
  });

  it("folds the tree behind Files (n) on a narrow pane, and to a strip on a wide one (T-75)", async () => {
    const pane = layOut(400);
    const open = async () => {
      render(<PrPage params={{ repo: "acme/shop", number: "12", tab: "files" }} />, {
        wrapper: TooltipProvider,
      });
      return within(await screen.findByRole("navigation", { name: "Files" }));
    };
    const file = { name: /^keys\.ts/ };
    try {
      let tree = await open();
      expect(tree.getByRole("button", file)).toBeTruthy();
      fireEvent.click(tree.getByRole("button", { name: "Files (3)", expanded: true }));
      expect(tree.queryByRole("button", file)).toBeNull();
      expect(fileTree.get().collapsed).toBe(true);
      cleanup();
      // The same choice on a wide pane, where the tree sticks and is the one thing that scrolls (T-72).
      pane.width = 1000;
      tree = await open();
      expect(tree.queryByRole("button", file)).toBeNull();
      const nav = screen.getByRole("navigation", { name: "Files" });
      const changed = screen.getByRole("tabpanel", { name: /^Files changed/ });
      const scrollers = [...changed.querySelectorAll<HTMLElement>("*")].filter((e) =>
        /(^|\s)(overflow-y-auto|overflow-auto|overflow-y-scroll)/.test(e.className),
      );
      expect(scrollers).toEqual([nav]);
      expect(nav.className).toMatch(/(^|\s)sticky/);
      fireEvent.click(tree.getByRole("button", { name: "Show the file tree", expanded: false }));
      expect(tree.getByRole("button", file)).toBeTruthy();
    } finally {
      pane.restore();
    }
  });

  it("resizes, collapses and resets the tree from its handle, and remembers it (T-75)", async () => {
    const pane = layOut(1000);
    fileTree.change({ width: 320, collapsed: true });
    try {
      render(<PrPage params={{ repo: "acme/shop", number: "12", tab: "files" }} />, {
        wrapper: TooltipProvider,
      });
      const handle = await screen.findByRole("separator", { name: "Resize the file tree" });
      const after = (key: string) => {
        fireEvent.keyDown(handle, { key });
        return fileTree.get();
      };
      // Open at the width it had, not at the minimum.
      expect(after("Enter")).toEqual({ width: 320, collapsed: false });
      expect(after("ArrowLeft")).toEqual({ width: 304, collapsed: false });
      expect(after("End")).toEqual({ width: 480, collapsed: false });
      expect(after("Home")).toEqual({ width: 480, collapsed: true });
      expect(after("ArrowRight")).toEqual({ width: 480, collapsed: false });
      fireEvent.doubleClick(handle);
      expect(fileTree.get()).toEqual({ width: 224, collapsed: false });
      act(() => fileTree.change({ width: 160 }));
      expect(after("ArrowLeft")).toEqual({ width: 160, collapsed: true });
    } finally {
      pane.restore();
    }
  });

  it("places a left-side thread on its old line, and keeps threads no line holds", async () => {
    const base = detail(12);
    hub.details[12] = detail(12, {
      threads: [
        {
          ...base.threads[0]!,
          id: "l1",
          side: "left",
          line: 13,
          comments: [{ ...base.threads[0]!.comments[0]!, body: "Why drop old()?" }],
        },
        {
          ...base.threads[0]!,
          id: "b1",
          path: "assets/logo.png",
          line: 3,
          comments: [{ ...base.threads[0]!.comments[0]!, body: "On the binary" }],
        },
        {
          ...base.threads[0]!,
          id: "g1",
          path: "gone.ts",
          line: 1,
          comments: [{ ...base.threads[0]!.comments[0]!, body: "On a file not listed" }],
        },
      ],
      timeline: [],
    });
    render(<PrPanel id="t1" pane="center" />);
    await screen.findByRole("heading", { name: /PR 12/ });
    fireEvent.mouseDown(screen.getByRole("tab", { name: /^Files changed/ }), { button: 0 });
    const keys = await screen.findByRole("article", { name: "src/keys.ts" });
    expect(within(keys).getByText("Why drop old()?")).toBeTruthy();
    expect(within(keys).queryByText("On lines this diff doesn't show:")).toBeNull();
    const logo = screen.getByRole("article", { name: "assets/logo.png" });
    expect(within(logo).getByText("On the binary")).toBeTruthy();
    expect(screen.getByText("On a file not listed")).toBeTruthy();
  });

  it("opens a folded file from the tree, and renders a far diff only once it comes near", async () => {
    near.now = false;
    near.waiting = [];
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    try {
      render(<PrPanel id="t1" pane="center" />);
      await screen.findByRole("heading", { name: /PR 12/ });
      fireEvent.mouseDown(screen.getByRole("tab", { name: /^Files changed/ }), { button: 0 });
      const keys = await screen.findByRole("article", { name: "src/keys.ts" });
      // Not near yet: a placeholder as tall as its lines.
      expect(within(keys).queryByText(/store\(key\);/)).toBeNull();
      act(() => near.waiting.forEach((go) => go()));
      expect(within(keys).getByText(/store\(key\);/)).toBeTruthy();
      fireEvent.click(within(keys).getByRole("button", { name: "Fold src/keys.ts" }));
      expect(within(keys).queryByText(/store\(key\);/)).toBeNull();
      const tree = screen.getByRole("navigation", { name: "Files" });
      fireEvent.click(within(tree).getByText("keys.ts"));
      await waitFor(() => expect(scrolled).toEqual(["pr-12-file-0"]));
      // Open again, and in view: it renders.
      act(() => near.waiting.forEach((go) => go()));
      expect(within(keys).getByText(/store\(key\);/)).toBeTruthy();
    } finally {
      near.now = true;
    }
  });

  it("opens on the Files tab scrolled to a file when a link says tab=files&file= (T-64)", async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    render(
      <PrPage params={{ repo: "acme/shop", number: "12", tab: "files", file: "src/old.ts" }} />,
    );
    await screen.findByRole("navigation", { name: "Files" });
    expect(screen.getByRole("tab", { name: /^Files changed/ }).getAttribute("data-state")).toBe(
      "active",
    );
    await waitFor(() => expect(scrolled).toEqual(["pr-12-file-1"]));
  });

  it("opens on Conversation without a tab, or with one that isn't a tab", async () => {
    render(<PrPage params={{ repo: "acme/shop", number: "12", tab: "nope" }} />);
    const heading = await screen.findByRole("heading", { name: /PR 12/ });
    expect(screen.getByRole("tab", { name: /^Conversation/ }).getAttribute("data-state")).toBe(
      "active",
    );
    // Only the tab's content is centred; the header and the tab bar stay left (T-80).
    const inColumn = (e: HTMLElement) => e.closest(`.${COLUMN.split(" ").join(".")}`) !== null;
    expect(inColumn(heading)).toBe(false);
    expect(inColumn(screen.getByRole("tablist", { name: "Pull request" }))).toBe(false);
    expect(inColumn(screen.getByText("Looks close"))).toBe(true);
  });

  it("reads the files again on Refresh", async () => {
    render(<PrPanel id="t1" pane="center" />);
    await screen.findByRole("heading", { name: /PR 12/ });
    fireEvent.mouseDown(screen.getByRole("tab", { name: /^Files changed/ }), { button: 0 });
    await screen.findByRole("navigation", { name: "Files" });
    const count = () => hub.calls.filter((c) => c.name === "pulls.pullRequestFiles").length;
    const before = count();
    fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));
    await waitFor(() => expect(count()).toBe(before + 1));
  });

  it("folds a lone folder into its parent in the tree", () => {
    const f = (path: string) =>
      ({
        path,
        previousPath: null,
        status: "added",
        additions: 1,
        deletions: 0,
        patch: "",
      }) as const;
    const root = treeOf([f("src/routes/a.ts"), f("src/routes/b.ts"), f("README.md")]);
    expect(root.folders.map((d) => d.name)).toEqual(["src/routes"]);
    expect(root.files.map((x) => x.path)).toEqual(["README.md"]);
  });
});

describe("writing to GitHub (ticket-page.md 8): the person's own actions", () => {
  const writes = () =>
    hub.calls.filter((c) => /^pulls\.(comment|reply|resolveThread|review|merge)$/.test(c.name));
  const open = async () => {
    render(<PrPanel id="t1" pane="center" />);
    await screen.findByRole("heading", { name: /PR 12/ });
  };

  it("comments, then reads the PR again", async () => {
    await open();
    const before = reads().length;
    fireEvent.change(screen.getByLabelText("Add a comment"), { target: { value: "Ship it" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() =>
      expect(writes()).toEqual([
        { name: "pulls.comment", input: { projectId: "p1", number: 12, body: "Ship it" } },
      ]),
    );
    await waitFor(() => expect(reads().length).toBe(before + 1));
  });

  it("replies in a thread and resolves it", async () => {
    await open();
    const thread = screen.getByRole("article", { name: "Review thread on src/keys.ts:14" });
    fireEvent.click(within(thread).getByRole("button", { name: "Reply" }));
    fireEvent.change(within(thread).getByLabelText("Reply on src/keys.ts"), {
      target: { value: "Done" },
    });
    fireEvent.click(within(thread).getAllByRole("button", { name: "Reply" }).at(-1)!);
    await waitFor(() =>
      expect(writes()[0]?.input).toEqual({
        projectId: "p1",
        number: 12,
        threadId: "th1",
        body: "Done",
      }),
    );
    fireEvent.click(within(thread).getByRole("button", { name: "Resolve" }));
    await waitFor(() =>
      expect(writes()[1]).toEqual({
        name: "pulls.resolveThread",
        input: { projectId: "p1", number: 12, threadId: "th1", resolved: true },
      }),
    );
  });

  it("asks for a merge's confirmation with the PR's title and base, at the head it shows", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Merge #12 into main?")).toBeTruthy();
    expect(writes()).toEqual([]);
    hub.writeFail = "Head branch was modified. Review and try the merge again.";
    fireEvent.click(within(dialog).getByRole("button", { name: "Merge" }));
    expect(await within(dialog).findByRole("alert")).toBeTruthy();
    expect(writes().at(-1)).toEqual({
      name: "pulls.merge",
      input: {
        projectId: "p1",
        number: 12,
        method: "squash",
        expectedHead: "b".repeat(40),
        confirm: true,
      },
    });
  });

  it("reviews: an approval may be bare, a change request needs its words", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Write a review" }));
    const submit = await screen.findByRole("button", { name: "Submit review" });
    fireEvent.click(screen.getByRole("radio", { name: "Request changes" }));
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Approve" }));
    fireEvent.click(submit);
    await waitFor(() =>
      expect(writes()).toEqual([
        {
          name: "pulls.review",
          input: { projectId: "p1", number: 12, event: "approve", body: "" },
        },
      ]),
    );
  });

  it("warns in the merge's confirmation of failing checks and a missing approval", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Some checks failed.")).toBeTruthy();
    expect(within(dialog).getByText("A reviewer asked for changes.")).toBeTruthy();
  });

  it("keeps a comment's draft across sub-tabs", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Add a comment"), {
      target: { value: "Half a thought" },
    });
    fireEvent.mouseDown(screen.getByRole("tab", { name: /^Commits/ }), { button: 0 });
    expect(screen.queryByLabelText("Add a comment")).toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: /^Conversation/ }), { button: 0 });
    expect((screen.getByLabelText("Add a comment") as HTMLTextAreaElement).value).toBe(
      "Half a thought",
    );
    fireEvent.change(screen.getByLabelText("Add a comment"), { target: { value: "" } });
  });

  it("offers no merge for a PR that can't merge", async () => {
    hub.details[12] = detail(12, { pr: { ...detail(12).pr, mergeable: "conflicting" } });
    await open();
    expect(screen.queryByRole("button", { name: "Merge" })).toBeNull();
  });
});

describe("proposed actions on the PR's page (pr-proposals.md 4)", () => {
  const line = (over: object) => ({
    path: "src/keys.ts",
    line: 13,
    startLine: null,
    side: "right",
    body: "Await the store.",
    context: [{ kind: "add", old: null, new: 13, text: "store(key);", marked: true }],
    ...over,
  });
  const proposal = (id: string, over: object = {}) => ({
    id,
    projectId: "p1",
    repo: "acme/shop",
    number: 12,
    title: "PR 12",
    commit: "b".repeat(40),
    actions: [{ kind: "comment", body: `Words of ${id}` }],
    reason: `Why ${id}`,
    status: "waiting",
    revision: 1,
    hash: "h1",
    proposedBy: "agent",
    proposerSession: null,
    proposerTitle: null,
    declineReason: null,
    sent: null,
    edited: false,
    head: null,
    results: null,
    createdAt: at(2),
    updatedAt: at(2),
    expiresAt: at(-100),
    decidedAt: null,
    ...over,
  });
  const open = async () => {
    render(<PrPanel id="t1" pane="center" />);
    await screen.findByRole("heading", { name: /PR 12/ });
  };
  const tab = (name: RegExp) =>
    fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });

  it("shows the waiting ones above the conversation and counts them; one decided here stays, older ones fold", async () => {
    hub.proposals = [
      proposal("pp_1"),
      proposal("pp_2", { number: 9 }),
      proposal("pp_3", { status: "declined", decidedAt: at(1) }),
    ];
    await open();
    const section = await screen.findByRole("region", { name: "Proposed actions" });
    expect(within(section).getByText("Why pp_1")).toBeTruthy();
    expect(within(section).queryByText("Why pp_2")).toBeNull();
    expect(within(section).queryByText("Why pp_3")).toBeNull();
    expect(screen.getByRole("tab", { name: /^Conversation/ }).textContent).toMatch(/1 proposed/);

    await send({
      type: "pulls.proposalUpserted",
      proposal: proposal("pp_1", { status: "approved", decidedAt: at(0), updatedAt: at(0) }),
    });
    await waitFor(() => expect(within(section).getByText("Approved")).toBeTruthy());
    expect(screen.getByRole("tab", { name: /^Conversation/ }).textContent).not.toMatch(/proposed/);
    fireEvent.click(within(section).getByRole("button", { name: /Decided earlier/ }));
    expect(within(section).getByText("Why pp_3")).toBeTruthy();
  });

  it("marks the lines a waiting one comments on, apart when their code changed; a mark opens the card, edits kept", async () => {
    hub.proposals = [
      proposal("pp_1", {
        actions: [
          {
            kind: "review",
            event: "comment",
            body: "Two things.",
            comments: [
              line({}),
              line({
                line: 12,
                body: "Was about other code.",
                context: [{ kind: "ctx", old: 12, new: 12, text: "let a;", marked: true }],
              }),
            ],
          },
        ],
      }),
    ];
    await open();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Send line comment 2/ }));
    tab(/^Files changed/);
    const keys = await screen.findByRole("article", { name: "src/keys.ts" });
    const placed = within(within(keys).getByRole("table")).getByText("Await the store.");
    expect(placed).toBeTruthy();
    expect(within(within(keys).getByRole("table")).queryByText("Was about other code.")).toBeNull();
    expect(within(keys).getByText("Was about other code.")).toBeTruthy();

    fireEvent.click(within(keys).getAllByRole("button", { name: /Open the proposal/ })[0]!);
    const box = await screen.findByRole("checkbox", { name: /Send line comment 2/ });
    expect(box.getAttribute("data-state")).toBe("unchecked");
    await waitFor(() => expect(document.activeElement?.getAttribute("data-proposal")).toBe("pp_1"));
  });
});
