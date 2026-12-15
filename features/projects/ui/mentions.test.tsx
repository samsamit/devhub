// @vitest-environment happy-dom
// File and path mentions (docs/specs/mentions.md 3): what the finders take,
// chips only for what exists (best-effort) or as missing (a link), the file
// chip opening its preview beside the chat, and the path chip revealing.

import {
  createLayoutStore,
  layoutStore,
  MentionScopeProvider,
  setMentions,
} from "@dev-hub/core/client";
import { Markdown } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  fileTarget,
  findFiles,
  findPaths,
  forgetPathInfos,
  projectsMentions,
} from "./mentions.tsx";
import { fileView, rangeOfParams } from "./lines.ts";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  listenToHub: () => () => {},
}));

const targets = (found: { target: string }[]) => found.map((m) => m.target);

describe("finding paths and files in text", () => {
  it("takes absolute and home paths of two parts or more, not URLs or words", () => {
    expect(
      targets(
        findPaths(
          "In /tmp/t12-shots and ~/.dev-hub/library. Not /tmp, and/or, https://x.io/a/b or a/b/c.",
          {},
        ),
      ),
    ).toEqual(["/tmp/t12-shots", "~/.dev-hub/library"]);
  });

  it("takes relative files with an extension and a line, only in a project's chat", () => {
    const text = "See features/tickets/ui/row.tsx:42, ./src/a.ts and docs/plan (no ext).";
    expect(targets(findFiles(text, { project: "p1" }))).toEqual([
      "features/tickets/ui/row.tsx:42",
      "src/a.ts",
    ]);
    expect(findFiles(text, {})).toEqual([]);
    expect(targets(findFiles("https://x.io/src/a.ts /abs/src/a.ts", { project: "p1" }))).toEqual(
      [],
    );
  });

  it("leaves network folders alone", () => {
    expect(findPaths("/net/evil.example/x and /Network/Servers/y", {})).toEqual([]);
  });

  it("stays linear on long agent text", () => {
    for (const text of ["+a/".repeat(20_000), "a/".repeat(30_000), "/a".repeat(30_000)]) {
      const started = performance.now();
      findFiles(text, { project: "p1" });
      findPaths(text, {});
      expect(performance.now() - started, text.slice(0, 6)).toBeLessThan(500);
    }
  });

  it("takes ranged files in every form, not bare numbers or times", () => {
    const text =
      "See src/a.ts:10-24, src/b.ts:L10-L24, src/c.ts#L3-L9, src/d.ts:L5 and src/e.ts:7:2. " +
      "Lines 10-24 and 12:30-13:00 are prose.";
    expect(targets(findFiles(text, { project: "p1" }))).toEqual([
      "src/a.ts:10-24",
      "src/b.ts:L10-L24",
      "src/c.ts#L3-L9",
      "src/d.ts:L5",
      "src/e.ts:7:2",
    ]);
  });

  it("gives no chip, and not a shorter one, for a malformed suffix", () => {
    const find = (t: string) => targets(findFiles(t, { project: "p1" }));
    expect(find("src/a.ts:10–24 and src/b.ts#L3–L9.")).toEqual([
      "src/a.ts:10–24",
      "src/b.ts#L3–L9",
    ]);
    for (const bad of [
      "src/a.ts:10-24x",
      "src/a.ts:1-2-3",
      "src/a.ts:12:30-13:00",
      "src/a.ts:1:2:3",
    ]) {
      expect(find(`See ${bad} here`), bad).toEqual([]);
    }
    expect(find("In src/a.ts: it is")).toEqual(["src/a.ts"]);
    expect(find("In src/a.ts, and src/b.ts:7.")).toEqual(["src/a.ts", "src/b.ts:7"]);
  });

  it("splits a file target into its path and range", () => {
    expect(fileTarget("src/a.ts:42:7")).toEqual({
      path: "src/a.ts",
      range: { from: 42, to: 42 },
    });
    expect(fileTarget("src/a.ts:L10-L24")).toEqual({
      path: "src/a.ts",
      range: { from: 10, to: 24 },
    });
    expect(fileTarget("src/a.ts")).toEqual({ path: "src/a.ts" });
  });

  it("gives each range its own history entry, and one for the same range", () => {
    const store = createLayoutStore(null);
    for (const range of [
      { from: 10, to: 24 },
      { from: 10, to: 24 },
      { from: 10, to: 30 },
      { from: 10, to: 10 },
    ]) {
      store.openView(fileView("p1", "a.ts", range), "right");
    }
    expect(store.getHistory("right").entries.map((e) => e?.params)).toEqual([
      { project: "p1", path: "a.ts", from: "10", to: "24" },
      { project: "p1", path: "a.ts", from: "10", to: "30" },
      { project: "p1", path: "a.ts", line: "10" },
    ]);
  });

  it("writes a view's params, a single line keeping `line`", () => {
    expect(fileView("p1", "a.ts", { from: 3, to: 3 }).params).toEqual({
      project: "p1",
      path: "a.ts",
      line: "3",
    });
    expect(fileView("p1", "a.ts", { from: 3, to: 9 }).params).toEqual({
      project: "p1",
      path: "a.ts",
      from: "3",
      to: "9",
    });
    expect(rangeOfParams({ line: "4" })).toEqual({ from: 4, to: 4 });
    expect(rangeOfParams({ from: "9", to: "3" })).toEqual({ from: 3, to: 9 });
    expect(rangeOfParams({})).toBeUndefined();
  });
});

describe("the chips", () => {
  const exists = new Map([
    ["/work/api/src/a.ts", { kind: "file", size: 2048 }],
    ["/tmp/shots", { kind: "dir", size: null }],
  ]);
  beforeEach(() => {
    forgetPathInfos();
    setMentions(projectsMentions);
    callVerb.mockImplementation(async (name: string, input: { path?: string }) => {
      if (name === "projects.list") {
        return { projects: [{ id: "p1", name: "api", path: "/work/api", hidden: false }] };
      }
      if (name === "projects.pathInfo") {
        const hit = exists.get(input.path!);
        return {
          path: input.path,
          exists: !!hit,
          kind: hit?.kind ?? null,
          size: hit?.size ?? null,
        };
      }
      if (name === "projects.reveal") return { path: input.path };
      throw new Error(`unexpected verb ${name}`);
    });
  });
  afterEach(() => {
    cleanup();
    setMentions([]);
    callVerb.mockReset();
    layoutStore.closeView("right");
  });

  const chat = (text: string) =>
    render(
      <div data-pane="center">
        <MentionScopeProvider project="p1">
          <Markdown text={text} />
        </MentionScopeProvider>
      </div>,
    );

  it("opens a file's preview beside the chat, at its line", async () => {
    chat("The handler is in src/a.ts:2.");
    fireEvent.click(await screen.findByRole("button", { name: "Preview src/a.ts:2" }));
    expect(layoutStore.getState().views.right).toEqual({
      kind: "projects.file",
      params: { project: "p1", path: "src/a.ts", line: "2" },
    });
  });

  it("shows a ranged file as a short label and opens it with from and to", async () => {
    chat("The handler is in src/a.ts:L10-L24.");
    const chip = await screen.findByRole("button", { name: "Preview src/a.ts:L10-L24" });
    expect(chip.textContent).toContain("a.ts:10–24");
    fireEvent.click(chip);
    expect(layoutStore.getState().views.right).toEqual({
      kind: "projects.file",
      params: { project: "p1", path: "src/a.ts", from: "10", to: "24" },
    });
  });

  it("labels a single line short too", async () => {
    chat("The handler is in src/a.ts:L5.");
    const chip = await screen.findByRole("button", { name: "Preview src/a.ts:L5" });
    expect(chip.textContent).toContain("a.ts:5");
    expect(chip.textContent).not.toContain("src/");
  });

  it("reveals a folder through the reveal verb, and leaves unknown paths as text", async () => {
    const { container } = chat("Shots in /tmp/shots; the route /api/v1/users stays text.");
    fireEvent.click(
      await screen.findByRole("button", { name: "Reveal /tmp/shots in the file browser" }),
    );
    expect(callVerb).toHaveBeenCalledWith("projects.reveal", { path: "/tmp/shots" });
    await vi.waitFor(() =>
      expect(callVerb).toHaveBeenCalledWith("projects.pathInfo", { path: "/api/v1/users" }),
    );
    expect(container.textContent).toContain("/api/v1/users stays text");
    expect(screen.queryByRole("button", { name: /api\/v1/ })).toBeNull();
  });

  it("shows a linked path that doesn't exist as missing, with no action", async () => {
    const { container } = chat("[old shots](devhub:path//tmp/gone)");
    await vi.waitFor(() => expect(container.querySelector(".line-through")).not.toBeNull());
    expect(screen.queryByRole("button")).toBeNull();
    expect(callVerb).not.toHaveBeenCalledWith("projects.reveal", expect.anything());
  });

  it("asks again when a card opens, so a folder made after it was named shows", async () => {
    const { container } = chat("[shots](devhub:path//tmp/later)");
    await vi.waitFor(() => expect(container.querySelector(".line-through")).not.toBeNull());
    exists.set("/tmp/later", { kind: "dir", size: null });
    fireEvent.focus(container.querySelector("[tabindex='0']")!);
    expect(
      await screen.findByRole("button", { name: "Reveal /tmp/later in the file browser" }),
    ).toBeTruthy();
    exists.delete("/tmp/later");
  });

  it("finds a linked file in the project its link names", async () => {
    render(<Markdown text="[a.ts](devhub:file/src/a.ts?project=api)" />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview src/a.ts" }));
    expect(layoutStore.getState().views.right?.params).toEqual({ project: "p1", path: "src/a.ts" });
  });
});
