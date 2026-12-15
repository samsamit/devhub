// @vitest-environment happy-dom
// The harness in the shell: no sidebar section; an entry in Settings'
// navigation that opens the harness view in the center (the view has its own
// navigation and editors, and opens files in the panes); the command and its
// shortcut stay.

import { expect, it } from "vite-plus/test";
import ui from "./index.tsx";

it("is reached from Settings, by an entry that opens its view, and has no sidebar section", () => {
  expect(ui.sidebar ?? []).toEqual([]);
  expect(ui.sidebarTop ?? []).toEqual([]);
  const [entry, ...more] = ui.settings ?? [];
  expect(more).toEqual([]);
  expect(entry).toMatchObject({ title: "Harness", view: { kind: "harness", params: {} } });
  expect(entry?.Page).toBeUndefined();
  expect(entry?.description).toMatch(/skills, agents and rules/i);
  expect(entry?.keywords).toEqual(expect.arrayContaining(["skills", "agents", "rules"]));
  expect(ui.views?.map((v) => v.kind)).toContain("harness");
});

it("keeps its command and shortcut", () => {
  expect(ui.commands?.find((c) => c.id === "harness.open")).toMatchObject({
    title: "Show skills, agents and rules",
    shortcut: "g h",
  });
});
