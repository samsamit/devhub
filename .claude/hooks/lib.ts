// Shared helpers for dev-hub's Claude Code hooks.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const ROOT = process.env.CLAUDE_PROJECT_DIR ?? join(import.meta.dirname, "..", "..");

export function readInput(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

export function run(cmd: string, args: string[]): { ok: boolean; output: string } {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, FORCE_COLOR: "0" },
  });
  return { ok: r.status === 0, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const CODE = /\.(ts|tsx|js|jsx|css|json)$/;
const SKIP = [`docs${sep}`, `.claude${sep}skills${sep}`, `node_modules${sep}`, `dist${sep}`];

/** Repo-relative paths of code files dev-hub's checks cover. */
export function codeFiles(paths: string[]): string[] {
  return [...new Set(paths)]
    .map((p) => relative(ROOT, p.startsWith("/") ? p : join(ROOT, p)))
    .filter((p) => !p.startsWith("..") && CODE.test(p) && !SKIP.some((s) => p.startsWith(s)))
    .filter((p) => existsSync(join(ROOT, p)));
}

/** UI files the design detector should look at. */
export function uiFiles(paths: string[]): string[] {
  return paths.filter(
    (p) =>
      /\.(tsx|css)$/.test(p) &&
      (p.startsWith(`web${sep}`) ||
        p.startsWith(`core${sep}ui${sep}`) ||
        /^features\/[^/]+\/ui\//.test(p)),
  );
}

/** Last lines of a long output, so feedback stays short. */
export function tail(text: string, lines = 60): string {
  const all = text.trimEnd().split("\n");
  return (all.length > lines ? ["…", ...all.slice(-lines)] : all).join("\n");
}

export const IMPECCABLE = join(ROOT, ".claude", "skills", "impeccable", "scripts", "impeccable");
