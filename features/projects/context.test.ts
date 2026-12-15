// Lines of a project file as context (docs/specs/context-picker.md 4): read at
// send time through the project's own containment, numbered as Claude Code's
// Read output, and told when they have changed since the person picked them.

import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  linesHash,
  migrate,
  openDatabase,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { fileContext } from "./context.ts";
import manifest from "./manifest.ts";

type Out = { text: string; items: { title: string | null }[] };

let ctx: VerbContext;
let root: string;
let id: string;

beforeEach(async () => {
  const db = openDatabase(":memory:");
  migrate(db, [manifest]);
  ctx = createVerbContext({ registry: createRegistry([manifest]), db, bus: createEventBus() });
  root = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-lines-")));
  mkdirSync(join(root, "src"));
  writeFileSync(
    join(root, "src/a.ts"),
    Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n",
  );
  ({
    project: { id },
  } = (await ctx.call!("projects.add", { path: root })) as { project: { id: string } });
});

const read = (
  target: string,
  params: Record<string, string> = {},
  mode: "brief" | "full" = "full",
) => fileContext.read({ target, params: { project: id, ...params } }, mode, ctx);

const lines = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);

describe("the file context provider", () => {
  it("names the lines and the project, then numbers them as Read does", async () => {
    const out = await read("src/a.ts:L12-L14");
    expect(out?.title).toBe("src/a.ts:12–14");
    expect(out?.text).toBe(
      `Lines 12–14 of src/a.ts in project ${root.split("/").at(-1)}\n` +
        "    12→line 12\n    13→line 13\n    14→line 14",
    );
  });

  it("reads one line as one", async () => {
    const out = await read("src/a.ts:L3");
    expect(out?.text.split("\n")[0]).toMatch(/^Line 3 of src\/a\.ts/);
    expect(out?.title).toBe("src/a.ts:3");
  });

  it("is silent when the hash still matches", async () => {
    const out = await read("src/a.ts:L2-L4", { h: linesHash(lines(2, 4)) });
    expect(out?.text).not.toMatch(/changed/);
  });

  it("says the lines changed when the hash does not match", async () => {
    const out = await read("src/a.ts:L2-L4", { h: "deadbeef" });
    expect(out?.text).toContain(
      "These lines changed since the person picked them: this is what lines 2–4 hold now.",
    );
    expect(out?.text).toContain("     2→line 2");
  });

  it("sends the lines that exist, with a note, past the end", async () => {
    const out = await read("src/a.ts:L19-L25");
    expect(out?.text).toContain("    19→line 19\n    20→line 20");
    expect(out?.text).not.toContain("21→");
    expect(out?.text).toContain("The file has 20 lines, so lines 21–25 aren't in it.");
  });

  it("notes a range wholly past the end", async () => {
    const out = await read("src/a.ts:L30-L40");
    expect(out?.text).toContain("The file has 20 lines, so lines 30–40 aren't in it.");
  });

  it("is not found for a missing file, a folder, an unknown project and a binary file", async () => {
    writeFileSync(join(root, "bin.dat"), Buffer.from([1, 0, 2, 3]));
    expect(await read("src/none.ts:L1")).toBeNull();
    expect(await read("src:L1")).toBeNull();
    expect(await read("bin.dat:L1")).toBeNull();
    expect(
      await fileContext.read({ target: "src/a.ts:L1", params: { project: "nope" } }, "full", ctx),
    ).toBeNull();
  });

  it("refuses a path out of the project: `..`, an absolute path, a symlink out", async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-outside-")));
    writeFileSync(join(outside, "secret.txt"), "secret\n");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    expect(await read("../" + outside.split("/").at(-1) + "/secret.txt:L1")).toBeNull();
    expect(await read(`${outside}/secret.txt:L1`)).toBeNull();
    expect(await read("link.txt:L1")).toBeNull();
  });

  it("shows hidden characters in the path as marks, on one line", async () => {
    writeFileSync(join(root, "src/we‮ird.ts"), "x\n");
    const out = await read("src/we‮ird.ts:L1");
    expect(out?.title).toBe("src/we⟨U+202E⟩ird.ts:1");
    expect(out?.text.split("\n")[0]).toContain("⟨U+202E⟩");
  });

  it("goes through hub.context for the person, and not for an agent", async () => {
    const item = { kind: "file", target: "src/a.ts:L1-L2", params: { project: id }, mode: "full" };
    const out = (await ctx.call!("hub.context", { items: [item] })) as Out;
    expect(out.items[0]!.title).toBe("src/a.ts:1–2");
    expect(out.text).toContain("     1→line 1");
    await expect(ctx.as!("agent").call!("hub.context", { items: [item] })).rejects.toThrow(
      /user's to call/,
    );
  });
});
