// The library's own verbs and start-up at the verb seam, over a temp folder.
// How sessions load it and the harness edits it is tested in app/library.test.ts.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus, openDatabase, type VerbContext } from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createLibraryFeature } from "./manifest.ts";

let root: string;
let dir: string;
let ctx: VerbContext;
const feature = createLibraryFeature({ dir: () => dir });
const manifest = () => join(dir, ".claude-plugin", "plugin.json");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "library-"));
  dir = join(root, "home", "library");
  ctx = {
    db: openDatabase(":memory:"),
    emit: createEventBus().emit,
    // Stands in for the harness, which reads the library's files.
    call: async (name, input) => {
      if (name !== "harness.pluginFiles") throw new Error(`unexpected verb ${name}`);
      // The library names its own folder, so the harness needn't ask library.plugins back.
      expect(input).toEqual({ plugin: { name: "dev-hub", path: dir } });
      const at = (p: string) => join(dir, p);
      return {
        files: [
          {
            kind: "skill",
            name: "dev-hub:review",
            description: "Reviews",
            path: at("skills/review/SKILL.md"),
            problems: [],
          },
          {
            kind: "agent",
            name: "dev-hub:scout",
            description: null,
            path: at("agents/scout.md"),
            problems: ["no description in the frontmatter"],
          },
        ],
        plugins: [],
      };
    },
  };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function verb<T>(name: string): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `library.${name}`)!;
  return v.output.parse(await v.run(v.input.parse({}), ctx)) as T;
}

describe("start", () => {
  it("creates the plugin folder with a valid plugin.json on a fresh home", async () => {
    await feature.start!(ctx);
    expect(JSON.parse(readFileSync(manifest(), "utf8"))).toMatchObject({ name: "dev-hub" });
    expect(await verb("info")).toMatchObject({ folder: dir, name: "dev-hub", problems: [] });
  });

  it("leaves an existing plugin.json byte for byte", async () => {
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    const mine = '{"name":"my-kit",  "version": "1"}';
    writeFileSync(manifest(), mine);
    await feature.start!(ctx);
    await feature.start!(ctx);
    expect(readFileSync(manifest(), "utf8")).toBe(mine);
  });
});

describe("library.plugins", () => {
  it("names the library's folder with the plugin name its plugin.json gives", async () => {
    await feature.start!(ctx);
    expect(await verb("plugins")).toEqual({
      plugins: [{ name: "dev-hub", path: dir, place: "library" }],
    });
    writeFileSync(manifest(), '{ "name": "my-kit" }');
    expect(await verb("plugins")).toEqual({
      plugins: [{ name: "my-kit", path: dir, place: "library" }],
    });
  });

  it("names none while plugin.json is broken or gone: Claude Code would refuse the plugin", async () => {
    await feature.start!(ctx);
    writeFileSync(manifest(), '{ "name": "Not Valid" }');
    expect(await verb("plugins")).toEqual({ plugins: [] });
    rmSync(dir, { recursive: true });
    expect(await verb("plugins")).toEqual({ plugins: [] });
  });
});

describe("library.info", () => {
  it("lists the library's own skills and agents with their problems", async () => {
    await feature.start!(ctx);
    const info = await verb<{ skills: { name: string }[]; agents: { problems: string[] }[] }>(
      "info",
    );
    expect(info.skills.map((s) => s.name)).toEqual(["dev-hub:review"]);
    expect(info.agents).toEqual([
      {
        name: "dev-hub:scout",
        description: null,
        path: join(dir, "agents", "scout.md"),
        problems: ["no description in the frontmatter"],
      },
    ]);
  });

  it("reports a plugin.json Claude Code can't use", async () => {
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    writeFileSync(manifest(), "{ name: ");
    expect(await verb("info")).toMatchObject({
      name: "library",
      problems: [".claude-plugin/plugin.json is not valid JSON"],
    });
    rmSync(manifest());
    const info = await verb<{ problems: string[] }>("info");
    expect(info.problems[0]).toMatch(/can't be read \(ENOENT\)/);
  });
});
