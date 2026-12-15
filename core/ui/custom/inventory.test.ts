// Custom components are capped and listed (D14), so adding one is a visible,
// reviewed change rather than a quiet fork of a shadcn component.

import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, it } from "vite-plus/test";

const dir = import.meta.dirname;
const inventory = JSON.parse(readFileSync(join(dir, "inventory.json"), "utf8")) as {
  components: Record<string, string>;
};
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"))
  .map((f) => basename(f, ".tsx"));

it("lists every custom component with a reason", () => {
  for (const name of files) {
    expect(inventory.components[name], `${name}.tsx is not in inventory.json`).toBeTruthy();
  }
});

it("lists no component that doesn't exist", () => {
  for (const name of Object.keys(inventory.components)) expect(files).toContain(name);
});

it("stays within the cap of 11 (raised for PatchView, T-29, and FileTree, T-78)", () => {
  expect(files.length).toBeLessThanOrEqual(11);
});
