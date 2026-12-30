import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { claudeVersion, findClaude } from "./claude.ts";
import { VerbFailure } from "./verbs.ts";

const root = mkdtempSync(join(tmpdir(), "dev-hub-claude-"));
/** An executable `claude` in a folder of its own; returns the folder. */
function installed(folder: string, script = "echo '2.1.900 (Claude Code)'"): string {
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "claude"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(dir, "claude"), 0o755);
  return dir;
}
const noLogin = () => null;

describe("findClaude", () => {
  it("takes the first claude on PATH, never one a package put in node_modules/.bin", () => {
    const own = installed("own/bin");
    const later = installed("later/bin");
    const bundled = installed("repo/node_modules/.bin");
    const PATH = [bundled, join(root, "missing"), own, later].join(":");
    expect(findClaude({ PATH }, noLogin)).toBe(join(own, "claude"));
  });

  it("looks on the login shell's PATH when dev-hub's own has none", () => {
    const own = installed("login/bin");
    expect(findClaude({ PATH: "/nowhere" }, () => own)).toBe(join(own, "claude"));
  });

  describe("asking the login shell itself", () => {
    afterEach(() => vi.unstubAllEnvs());
    /** A shell whose start-up file runs `startup`, then the command it was given. */
    const shell = async (startup: string) => {
      const file = join(installed(`shell-${startup.length}`, `${startup}\neval "$2"`), "claude");
      vi.stubEnv("SHELL", file);
      // What it answered is kept per module.
      vi.resetModules();
      return (await import("./claude.ts")).findClaude;
    };

    it("reads its PATH past what its start-up files print", async () => {
      const own = installed("rc/bin");
      const find = await shell(`echo Welcome; PATH="${own}:$PATH"`);
      expect(find({ PATH: "/nowhere" })).toBe(join(own, "claude"));
    });

    it("gives up on one that hangs, its children too", async () => {
      const find = await shell("sleep 20");
      const before = Date.now();
      expect(() => find({ PATH: "/nowhere" })).toThrow(/not on PATH/);
      expect(Date.now() - before).toBeLessThan(10_000);
    }, 15_000);
  });

  it("runs DEV_HUB_CLAUDE_PATH over PATH, and refuses one that can't run", () => {
    const PATH = installed("own/bin");
    const chosen = join(installed("chosen"), "claude");
    expect(findClaude({ PATH, DEV_HUB_CLAUDE_PATH: chosen }, noLogin)).toBe(chosen);
    const gone = join(root, "gone/claude");
    expect(() => findClaude({ PATH, DEV_HUB_CLAUDE_PATH: gone }, noLogin)).toThrow(
      `DEV_HUB_CLAUDE_PATH names ${gone}, which isn't a program dev-hub can run`,
    );
  });

  it("fails, saying what to do, when there is no claude", () => {
    const find = () => findClaude({ PATH: "/nowhere" }, noLogin);
    expect(find).toThrow(VerbFailure);
    expect(find).toThrow(/install Claude Code.*DEV_HUB_CLAUDE_PATH/i);
  });
});

describe("claudeVersion", () => {
  it("asks the program itself, in the environment given, so a wrapper script answers too", async () => {
    const wrapper = join(
      installed("wrapper", 'echo "acme 1.0.0"; echo "$ACME_VERSION (Claude Code)"'),
      "claude",
    );
    expect(await claudeVersion(wrapper, { ACME_VERSION: "2.1.901" })).toBe("2.1.901");
  });

  it("is null when the program can't say", async () => {
    expect(await claudeVersion(join(root, "gone/claude"), {})).toBeNull();
    expect(await claudeVersion(join(installed("odd", "echo hello"), "claude"), {})).toBeNull();
  });
});
