// @vitest-environment happy-dom
// A project's tree in the browser: the newest read of a folder wins, and Refresh makes a closed
// folder read again when it is next opened.

import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { forgetTrees, loadFolder, refreshTree, setFolderOpen, useFolder } from "./tree-data.ts";

const hub = vi.hoisted(() => ({ answers: [] as ((name: string) => void)[] }));
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb: () =>
    new Promise((resolve) =>
      hub.answers.push((name) =>
        resolve({ entries: [{ name, path: name, kind: "file" }], truncated: false }),
      ),
    ),
}));

const node = () => renderHook(() => useFolder("p1", "src")).result.current;
const settled = () => new Promise((done) => setTimeout(done));

beforeEach(() => {
  forgetTrees();
  hub.answers = [];
});

it("keeps the newest read, whichever answer comes last", async () => {
  void loadFolder("p1", "src");
  void loadFolder("p1", "src");
  hub.answers[1]!("new");
  hub.answers[0]!("old");
  await settled();
  expect(node().entries?.[0]?.name).toBe("new");
});

it("forgets a closed folder on Refresh, a read of it still on its way too", async () => {
  setFolderOpen("p1", "src", true);
  setFolderOpen("p1", "src", false);
  void refreshTree("p1");
  hub.answers[0]!("old");
  await settled();
  expect(node().entries).toBeUndefined();
  const before = hub.answers.length;
  setFolderOpen("p1", "src", true);
  expect(hub.answers).toHaveLength(before + 1);
});
