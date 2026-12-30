// @vitest-environment happy-dom
// A PR's lines in chats (code-references.md): the `pr` chip (label, hover card, what a click
// opens, visible()), the `pulls.lines` view's states (a read, outdated, not pinned, binary, the
// old side sparse, an error), its link and its way to the Files tab, one history entry per snippet.

import {
  closeView,
  contextBlock,
  createLayoutStore,
  forgetChatTargets,
  layoutStore,
  linesHash,
  MentionScopeProvider,
  openedFrom,
  readKeptChips,
  registerComposer,
  resetChatDrafts,
  setContextKinds,
  setMentions,
  splitContext,
  stopPicking,
  type ContextChat,
} from "@dev-hub/core/client";
import { Markdown, SentContext } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  at: null as null | ((input: any) => unknown),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (name === "projects.list") return { projects: [{ id: "p1", name: "api" }] };
      if (name === "pulls.forProject") return forProject();
      if (name === "pulls.fileAt") {
        const out = hub.at!(input);
        if (out instanceof Error) throw out;
        return out;
      }
      return {};
    },
    listenToHub: () => () => {},
  };
});

const data = await import("./data.ts");
const { forgetProjects, loadProjects } = await import("./lines-data.ts");
const { LinesView } = await import("./LinesView.tsx");
const { pullsMentions } = await import("./mentions.tsx");
const { prContext, prOption } = await import("./context.ts");

const HEAD = "d".repeat(40);
const OLD = "a".repeat(40);

function forProject() {
  const pr = {
    repo: "acme/shop",
    number: 12,
    title: "Idempotency keys",
    url: "https://github.com/acme/shop/pull/12",
    state: "open",
    headBranch: "keys",
    baseBranch: "main",
    author: "bob",
    updatedAt: new Date().toISOString(),
    mergedAt: null,
    closedAt: null,
    checks: null,
    review: null,
    attention: "none",
  };
  return {
    status: {
      projectId: "p1",
      repo: "acme/shop",
      remote: "origin",
      state: "ok",
      message: null,
      account: "ann",
      accountSource: null,
      checkedAt: null,
      nextCheckAt: null,
      budget: null,
      watched: true,
      indexed: true,
    },
    prs: [pr],
    matches: [],
    matched: [],
  };
}

const text = Array.from({ length: 30 }, (_, i) => `const l${i + 1} = ${i + 1};`).join("\n");

function answer(over: Record<string, unknown> = {}) {
  return {
    path: "src/a.ts",
    side: "head",
    commit: HEAD,
    headOid: HEAD,
    outdated: false,
    pinned: true,
    source: "github",
    text,
    size: text.length,
    truncated: false,
    binary: false,
    changed: [12, 13],
    ...over,
  };
}

beforeEach(() => {
  hub.calls = [];
  hub.at = () => answer();
  forgetProjects();
  data.prStore.reset({ items: new Map(), ids: [] });
  layoutStore.closeView("right");
  resetChatDrafts();
  forgetChatTargets();
  setContextKinds([prContext]);
});
afterEach(() => {
  stopPicking();
  cleanup();
  setMentions([]);
  setContextKinds([]);
});

const params = (over: Record<string, string> = {}) => ({
  project: "p1",
  number: "12",
  path: "src/a.ts",
  side: "head",
  from: "10",
  to: "14",
  ...over,
});

const lines = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-line]")].map((e) => Number(e.getAttribute("data-line")));

const show = (over: Record<string, string> = {}) =>
  render(<LinesView params={params(over)} pane="right" />);

describe("the pr chip", () => {
  const chat = (md: string) =>
    render(
      <div data-pane="center">
        <MentionScopeProvider project="p1">
          <Markdown text={md} />
        </MentionScopeProvider>
      </div>,
    );
  beforeEach(() => setMentions(pullsMentions));

  it("labels the lines of a file and opens them in the right pane", async () => {
    chat("[x](devhub:pr/12/src/a.ts:L10-L24?commit=abc1234&project=api)");
    const chip = await screen.findByRole("button", { name: /Show lines of src\/a\.ts in #12/ });
    await waitFor(() => expect(chip.getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(chip);
    expect(layoutStore.getState().views.right).toEqual({
      kind: "pulls.lines",
      params: {
        project: "p1",
        number: "12",
        path: "src/a.ts",
        side: "head",
        commit: "abc1234",
        from: "10",
        to: "24",
      },
    });
  });

  it("shows #12 a.ts:10–24 when the link has no text of its own", async () => {
    chat("[](devhub:pr/12/src/a.ts:L10-L24)");
    const chip = await screen.findByRole("button", { name: /Show lines of/ });
    expect(chip.textContent).toContain("#12 a.ts:10–24");
  });

  it("shows `devhub:pr/12` as the PR's number and title, and opens its page", async () => {
    chat("[](devhub:pr/12)");
    const chip = await screen.findByRole("button", { name: "Open #12" });
    await waitFor(() => expect(chip.textContent).toContain("#12 Idempotency keys"));
    fireEvent.click(chip);
    expect(layoutStore.getState().views.right).toEqual({
      kind: "pulls.pr",
      params: { repo: "acme/shop", number: "12" },
    });
  });

  it("makes PR #N in the chat's project a chip, and a bare #N only one pulls knows", async () => {
    chat("PR #99 is new and #12 is open; #99 and `#99` aren't known.");
    const known = await screen.findByRole("button", { name: "Open #12" });
    expect(known.textContent).toBe("#12");
    expect(screen.getAllByRole("button", { name: /^Open #/ })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Open #99" }).textContent).toBe("PR #99");
    fireEvent.click(known);
    expect(layoutStore.getState().views.right).toEqual({
      kind: "pulls.pr",
      params: { repo: "acme/shop", number: "12" },
    });
  });

  it("keeps a whole inline code span's words and code look", async () => {
    chat("See `PR #12`.");
    const chip = await screen.findByRole("button", { name: "Open #12" });
    expect(chip.querySelector("code")?.textContent).toBe("PR #12");
  });

  it("with no project, links only a number pulls knows in one repo", async () => {
    render(<Markdown text="PR #12 and pull request 99" />);
    await screen.findByRole("button", { name: "Open #12" });
    expect(screen.queryByRole("button", { name: "Open #99" })).toBeNull();
  });

  it("opens the old side as base", async () => {
    chat("[x](devhub:pr/12/src/a.ts:L3?side=base)");
    fireEvent.click(await screen.findByRole("button", { name: /Show lines of/ }));
    expect(layoutStore.getState().views.right?.params).toMatchObject({ side: "base", from: "3" });
  });

  it("shows no control characters of a file name written by someone else", async () => {
    const evil = "src/a‮exe.ts";
    chat(`[](devhub:pr/12/${encodeURIComponent(evil)}:L1-L2)`);
    const chip = await screen.findByRole("button", { name: /Show lines of/ });
    expect(chip.textContent).not.toContain("‮");
    expect(chip.getAttribute("aria-label")).not.toContain("‮");
  });

  it("leaves a link the verb would refuse as its text", async () => {
    const { container } = chat("[bad](devhub:pr/0/a.ts) [worse](devhub:pr/1/..%2Fa.ts)");
    await waitFor(() => expect(container.textContent).toContain("bad"));
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the lines view", () => {
  it("asks for the file, shows the range with 5 lines around it and + marks", async () => {
    const { container } = show();
    expect(container.querySelector("[aria-busy]")).not.toBeNull();
    await screen.findByText("PR #12 · new (head) · ddddddd");
    expect(hub.calls.find((c) => c.name === "pulls.fileAt")!.input).toEqual({
      projectId: "p1",
      number: 12,
      path: "src/a.ts",
      side: "head",
    });
    expect(lines(container)).toEqual(Array.from({ length: 15 }, (_, i) => 5 + i));
    expect(container.querySelector('[data-line="12"]')!.getAttribute("data-mark")).toBe("added");
    expect(container.querySelector('[data-line="11"]')!.getAttribute("data-mark")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Whole file" }));
    expect(lines(container)).toHaveLength(30);
  });

  it("says a file is not pinned, and what its source is, without a warning", async () => {
    hub.at = () => answer({ pinned: false });
    show();
    const meta = await screen.findByText(/follows the latest commit/);
    expect(meta.textContent).toBe("PR #12 · new (head) · ddddddd · follows the latest commit");
    expect(meta.getAttribute("title")).toMatch(/GitHub at this commit/);
    expect(screen.queryByText(/Outdated/)).toBeNull();
  });

  it("warns once of an outdated commit and shows it at the latest", async () => {
    hub.at = () => answer({ commit: OLD, outdated: true, changed: null });
    show({ commit: OLD });
    const alert = await screen.findByText(
      /#12 has new commits since aaaaaaa \(now ddddddd\)\. Lines are shown as they were/,
    );
    expect(alert).toBeTruthy();
    expect(screen.getAllByText(/Outdated/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Show at the latest commit" }));
    expect(layoutStore.getState().views.right).toEqual({
      kind: "pulls.lines",
      params: { ...params({ commit: HEAD }) },
    });
  });

  it("shows the old side from the patch, sparse, with a gap and − marks", async () => {
    hub.at = () =>
      answer({
        side: "base",
        source: "patch",
        text: undefined,
        lines: [
          { line: 8, text: "eight" },
          { line: 9, text: "nine" },
          { line: 11, text: "eleven" },
        ],
        changed: [9],
      });
    const { container } = show({ side: "base", from: "9", to: "9" });
    await screen.findByText(/old \(base\)/);
    expect(lines(container)).toEqual([8, 9, 11]);
    // Lines 4 to 7 of the excerpt aren't in the patch (a gap first), nor is line 10.
    expect(container.querySelectorAll("[data-gap]")).toHaveLength(2);
    expect(container.querySelector('[data-line="9"]')!.getAttribute("data-mark")).toBe("removed");
    expect(screen.getByText(/old \(base\)/).getAttribute("title")).toMatch(/patch/);
  });

  it("warns, on the old side, that the numbers come from the latest changes", async () => {
    hub.at = () =>
      answer({
        side: "base",
        source: "patch",
        text: undefined,
        lines: [{ line: 9, text: "nine" }],
        changed: [9],
        asked: OLD,
        outdated: false,
      });
    show({ side: "base", commit: OLD, from: "9", to: "9" });
    expect(
      await screen.findByText(
        /The old side comes from #12's latest changes \(now ddddddd\), not aaaaaaa: line numbers may have moved\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Lines are shown as they were/)).toBeNull();
    expect(screen.getAllByRole("alert").length).toBeLessThanOrEqual(1);
  });

  it("gives the outdated warning its tone, a title and the word about marks", async () => {
    hub.at = () => answer({ commit: OLD, outdated: true, changed: null });
    const { container } = show({ commit: OLD });
    await screen.findByText("Outdated");
    const alert = container.querySelector('[data-slot="alert"]')!;
    expect(alert.className).toContain("bg-status-warning-soft");
    expect(alert.className).toContain("text-status-warning");
    expect(alert.textContent).toMatch(
      /marks for changed lines are shown only at the latest commit/,
    );
  });

  it("shows an error as an alert with Try again, and the latest commit when one was asked", async () => {
    hub.at = () => new Error("GitHub's limit is used up.");
    const { container } = show({ commit: OLD });
    await screen.findByText("Can't show these lines");
    expect(container.querySelector('[data-slot="alert"]')).not.toBeNull();
    const before = hub.calls.filter((c) => c.name === "pulls.fileAt").length;
    hub.at = () => answer();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText(/new \(head\)/);
    expect(hub.calls.filter((c) => c.name === "pulls.fileAt").length).toBe(before + 1);
  });

  it("offers the latest commit on an error only when a commit was asked, dropping it", async () => {
    hub.at = () => new Error("The commit aaaaaaa isn't one of #12's commits.");
    show({ commit: OLD });
    fireEvent.click(await screen.findByRole("button", { name: "Show at the latest commit" }));
    const opened = layoutStore.getState().views.right!.params;
    expect(opened.commit).toBeUndefined();
    expect(opened.path).toBe("src/a.ts");
    cleanup();
    hub.at = () => new Error("Nope.");
    show();
    await screen.findByText("Can't show these lines");
    expect(screen.queryByRole("button", { name: "Show at the latest commit" })).toBeNull();
  });

  it("lets a long path break after each slash", async () => {
    hub.at = () => answer();
    const { container } = show();
    await screen.findByText(/new \(head\)/);
    expect(container.querySelectorAll("h2 wbr").length).toBe(1);
    expect(container.querySelector("h2 span.whitespace-nowrap")!.textContent).toBe(":10–14");
  });

  it("says a binary file has no lines, and shows a refusal in pulls' words", async () => {
    hub.at = () => answer({ binary: true, text: undefined, changed: null });
    const first = show();
    await screen.findByText("A binary file");
    first.unmount();
    hub.at = () => new Error("src/a.ts isn't in abcdef1.");
    show();
    expect(await screen.findByText(/src\/a\.ts isn't in abcdef1\./i)).toBeTruthy();
    expect(screen.getByText("Can't show these lines")).toBeTruthy();
  });

  it("notes a file cut at 256 KB", async () => {
    hub.at = () => answer({ truncated: true, size: 400_000 });
    show();
    expect(await screen.findByText(/Only the start of the file is shown/)).toBeTruthy();
  });

  it("refuses a view whose params name no file of a PR", () => {
    render(<LinesView params={params({ path: "../x" })} pane="right" />);
    expect(screen.getByText("Can't show these lines")).toBeTruthy();
    expect(hub.calls.filter((c) => c.name === "pulls.fileAt")).toEqual([]);
  });

  it("shows a path with control characters as visible marks", async () => {
    hub.at = () => answer({ path: "src/a‮exe.ts" });
    show({ path: "src/a‮exe.ts" });
    const heading = await screen.findByRole("heading", { level: 2 });
    expect(heading.textContent).not.toContain("‮");
    expect(heading.textContent).toContain("src/a");
  });

  it("copies a link with the full commit, the selected lines and the project", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (t: string) => void written.push(t) },
    });
    const { container } = show({ commit: "ddddddd" });
    await screen.findByText(/new \(head\)/);
    fireEvent.click(container.querySelector('[data-line="12"] button')!);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toBe(`devhub:pr/12/src/a.ts:L12?commit=${HEAD}&project=api`);
  });

  it("opens the PR's Files tab on the file", async () => {
    show();
    await screen.findByText(/new \(head\)/);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Open in Files tab" }).hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open in Files tab" }));
    expect(layoutStore.getState().views.center).toEqual({
      kind: "pulls.pr",
      params: { repo: "acme/shop", number: "12", tab: "files", file: "src/a.ts" },
    });
  });

  it("has one scroller: the view itself never scrolls", async () => {
    const { container } = show();
    await screen.findByText(/new \(head\)/);
    expect((container.firstElementChild as HTMLElement).className).not.toMatch(/overflow-/);
    expect(within(container).getAllByRole("group").length).toBeGreaterThan(0);
  });
});

describe("history", () => {
  it("gives each distinct snippet its own entry, the same one only once", async () => {
    const { linesParams } = await import("./pr-link.ts");
    const store = createLayoutStore(null);
    const open = (from: number, to: number, commit?: string) =>
      store.openView(
        {
          kind: "pulls.lines",
          params: linesParams("p1", {
            number: 12,
            path: "src/a.ts",
            side: "head",
            range: { from, to },
            ...(commit ? { commit } : {}),
          }),
        },
        "right",
      );
    open(10, 24);
    open(10, 24);
    open(10, 30);
    open(10, 24, HEAD);
    expect(store.getHistory("right").entries).toHaveLength(3);
  });
});

const s1: ContextChat = { kind: "session", id: "s1" };
const kept = (chat: ContextChat) => readKeptChips(chat);
const gutter = (root: HTMLElement, n: number) =>
  root.querySelector<HTMLElement>(`[data-line="${n}"] [data-gutter]`)!;
const status = () => screen.getByRole("status").textContent;
const textLines = text.split("\n");

describe("the shared Add bar in the lines view", () => {
  it("names the cited lines, then the ones chosen, and says so", async () => {
    const { container } = show();
    await screen.findByText(/new \(head\)/);
    expect(screen.getByRole("group", { name: "Add lines to a chat" }).textContent).toContain(
      "Cited lines 10–14",
    );
    fireEvent.click(gutter(container, 12));
    fireEvent.click(gutter(container, 18), { shiftKey: true });
    expect(screen.getByRole("button", { name: /^Lines 12–18/ })).toBeTruthy();
    expect(status()).toBe("Lines 12–18 selected");
  });

  it("is off with a hint without a chat; Copy link and Clear work", async () => {
    show();
    await screen.findByText(/new \(head\)/);
    expect(screen.getByRole("button", { name: "Add to chat" })).toHaveProperty("disabled", true);
    expect(screen.getByText("Open a chat to add these lines")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(status()).toBe("No lines selected");
    expect(screen.getByRole("button", { name: "Copy link" })).toHaveProperty("disabled", true);
  });

  it("adds the lines as a pr item: the full commit, the project and the hash of the lines shown", async () => {
    registerComposer({ chat: s1, label: "Build T-64", pane: "center" });
    const { container } = show({ commit: "ddddddd" });
    await screen.findByText(/new \(head\)/);
    fireEvent.click(gutter(container, 12));
    fireEvent.click(gutter(container, 14), { shiftKey: true });
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Build T-64"' }));
    const [chip] = kept(s1);
    expect(chip!.option).toEqual({
      kind: "pr",
      target: "12/src/a.ts:L12-L14",
      params: { project: "p1", commit: HEAD, h: linesHash(textLines.slice(11, 14)) },
      title: "#12 a.ts:12–14",
      detail: "api",
    });
    expect(chip!.mode).toBe("full");
    expect(status()).toBe("Added lines 12–14 to Build T-64");
    expect(screen.getByText("Added to Build T-64")).toBeTruthy();
  });

  it("adds the old side with side=base and the hash of the lines the patch holds", async () => {
    registerComposer({ chat: s1, label: "Build", pane: "center" });
    const base = [
      { line: 8, text: "eight" },
      { line: 9, text: "nine" },
      { line: 11, text: "eleven" },
    ];
    hub.at = () =>
      answer({ side: "base", source: "patch", text: undefined, lines: base, changed: [9] });
    show({ side: "base", from: "8", to: "11" });
    await screen.findByText(/old \(base\)/);
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
    expect(kept(s1)[0]!.option).toMatchObject({
      target: "12/src/a.ts:L8-L11",
      params: { side: "base", commit: HEAD, h: linesHash(["eight", "nine", "eleven"]) },
    });
  });

  describe("the old side", () => {
    const base = [
      { line: 8, text: "eight" },
      { line: 9, text: "nine" },
      { line: 11, text: "eleven" },
      { line: 14, text: "fourteen" },
    ];
    const old = (over: Record<string, string>) => {
      registerComposer({ chat: s1, label: "Build", pane: "center" });
      hub.at = () =>
        answer({ side: "base", source: "patch", text: undefined, lines: base, changed: [9] });
      show({ side: "base", ...over });
      return screen.findByText(/old \(base\)/);
    };

    it("is named in the bar and in the item's title", async () => {
      await old({ from: "8", to: "9" });
      expect(screen.getByRole("group", { name: "Add lines to a chat" }).textContent).toContain(
        "Cited old lines 8–9",
      );
      fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
      expect(kept(s1)[0]!.option.title).toBe("#12 a.ts:8–9 (old)");
    });

    it("says only the patch's lines can be chosen, and adds only those within the choice", async () => {
      await old({ from: "10", to: "13" });
      fireEvent.click(screen.getByRole("button", { name: /^Cited old lines 10–13/ }));
      expect(screen.getByText(/Only the lines the patch holds/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
      expect(kept(s1)[0]!.option).toMatchObject({ target: "12/src/a.ts:L11" });
    });

    it("refuses a choice with none of the patch's lines", async () => {
      await old({ from: "12", to: "13" });
      fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
      expect(screen.getByRole("alert").textContent).toMatch(/holds none of lines 12–13/);
      expect(kept(s1)).toEqual([]);
    });
  });

  it("refuses more than 40,000 characters, rather than cutting them", async () => {
    registerComposer({ chat: s1, label: "Build", pane: "center" });
    const long = Array.from({ length: 80 }, () => "x".repeat(700)).join("\n");
    hub.at = () => answer({ text: long, changed: null });
    show({ from: "1", to: "80" });
    await screen.findByText(/new \(head\)/);
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
    expect(screen.getByRole("alert").textContent).toMatch(/one message carries 40,000/);
    expect(kept(s1)).toEqual([]);
  });

  it("copies the link with the project unless the chat is in it, and names a chat's other project", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    registerComposer({ chat: s1, label: "Build", pane: "center", project: "p1" });
    show({ commit: "ddddddd" });
    await screen.findByText(/new \(head\)/);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith(`devhub:pr/12/src/a.ts:L10-L14?commit=${HEAD}`);
  });

  it("says when the chat works in another project", async () => {
    registerComposer({ chat: s1, label: "Build", pane: "center", project: "p2" });
    show();
    await screen.findByText(/new \(head\)/);
    expect(
      screen.getByText(/These lines are from api; Build works in .*\. They go with their project/),
    ).toBeTruthy();
  });
});

describe("the pr kind", () => {
  it("has the modes Lines and Link only, starts in full, and keeps out of Recent", () => {
    expect(prContext.kind).toBe("pr");
    expect(prContext.modes?.map((m) => m.label)).toEqual(["Lines", "Link only"]);
    expect(prContext.modes?.map((m) => m.mode)).toEqual(["full", "link"]);
    expect(prContext.defaultMode).toBe("full");
    expect(prContext.recent).toBe(false);
    expect(prContext.search("a", {})).toEqual([]);
  });

  it("takes a chip with lines and a commit as its item, and no other", () => {
    const from = (target: string, params: Record<string, string>) =>
      prContext.fromMention!(target, params, {});
    expect(from("12/src/a.ts:L10-L24", { commit: HEAD, project: "api" })).toEqual(
      prOption(
        { project: "api", number: 12, path: "src/a.ts", side: "head", commit: HEAD },
        { from: 10, to: 24 },
      ),
    );
    expect(from("12/src/a.ts:L3", { commit: HEAD, project: "api", side: "base" })).toMatchObject({
      params: { side: "base" },
    });
    // Not pinned, not ranged, not a file, or not a link the verb would take.
    expect(from("12/src/a.ts:L10-L24", { project: "api" })).toBeNull();
    expect(from("12/src/a.ts", { commit: HEAD, project: "api" })).toBeNull();
    expect(from("12", { project: "api" })).toBeNull();
    expect(from("0/a.ts:L1", { commit: HEAD, project: "api" })).toBeNull();
  });

  it("takes the chat's project when the link names none, and the project's id for a name", async () => {
    await loadProjects();
    const one = (params: Record<string, string>, scope: { project?: string }) =>
      prContext.fromMention!("12/src/a.ts:L10-L24", { commit: HEAD, ...params }, scope);
    const byName = one({ project: "api" }, {});
    const byId = one({ project: "p1" }, {});
    const byScope = one({}, { project: "p1" });
    expect(byName).toEqual(byId);
    expect(byScope).toEqual(byId);
    expect(byId).toMatchObject({ params: { project: "p1" }, detail: "api" });
    // The link's own project wins over the chat's.
    expect(one({ project: "p1" }, { project: "other" })).toEqual(byId);
    expect(one({}, {})).toBeNull();
  });

  it("marks the old side in the title", () => {
    expect(
      prContext.fromMention!("12/src/a.ts:L3", { commit: HEAD, project: "api", side: "base" }, {}),
    ).toMatchObject({ title: "#12 a.ts:3 (old)" });
  });
});

describe("pick mode", () => {
  const heading = (root: HTMLElement) =>
    JSON.parse(root.querySelector("[data-context]")!.getAttribute("data-context")!);

  it("picks the lines chosen, from the view's heading, as a pr item", async () => {
    const { container } = show();
    await screen.findByText(/new \(head\)/);
    fireEvent.click(gutter(container, 12));
    expect(heading(container)).toMatchObject({
      kind: "pr",
      target: "12/src/a.ts:L12",
      params: { project: "p1", commit: HEAD, h: linesHash([textLines[11]!]) },
    });
  });

  it("names the lines chosen in its heading, not the ones the link cited", async () => {
    const { container } = show();
    await screen.findByText(/new \(head\)/);
    expect(container.querySelector("h2")!.textContent).toContain(":10–14");
    fireEvent.click(gutter(container, 12));
    expect(container.querySelector("h2")!.textContent).toContain(":12");
    expect(container.querySelector("h2")!.textContent).not.toContain("10–14");
  });

  it("is not pickable with no lines chosen", async () => {
    const { container } = show();
    await screen.findByText(/new \(head\)/);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(container.querySelector("[data-context]")).toBeNull();
  });
});

describe("a sent pr chip", () => {
  it("shows as the same chip and a click opens the lines at the sent commit and range from its chat", async () => {
    setMentions(pullsMentions);
    const sent = splitContext(
      `look\n\n${contextBlock([
        {
          kind: "pr",
          target: "12/src/a.ts:L12-L18",
          params: { project: "p1", commit: HEAD, h: "abc12345" },
          mode: "full",
          title: "#12 a.ts:12–18",
          text: "    12→x",
        },
      ])}`,
    );
    expect(sent.items).toHaveLength(1);
    render(
      <MentionScopeProvider project="p1" chat={{ kind: "session", id: "s1" }} chatName="Build">
        <SentContext items={sent.items} block={sent.block} />
      </MentionScopeProvider>,
    );
    const chip = await screen.findByRole("button", { name: /Show lines of src\/a\.ts in #12/ });
    // The kind's own default mode needs no tag.
    expect(screen.queryByText("Full")).toBeNull();
    await waitFor(() => expect(chip.getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(chip);
    const view = {
      kind: "pulls.lines",
      params: {
        project: "p1",
        number: "12",
        path: "src/a.ts",
        side: "head",
        commit: HEAD,
        from: "12",
        to: "18",
      },
    };
    expect(layoutStore.getState().views.right).toEqual(view);
    expect(openedFrom(view)).toMatchObject({ chat: { kind: "session", id: "s1" }, project: "p1" });
    closeView("right");
  });
});
