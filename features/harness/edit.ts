// Creating, editing and deleting harness files in place (P1): Claude's files
// stay the only copy. Every write is checked as harness.list would read it,
// and refused rather than leaving a file Claude Code trips on. Agent callers
// may change content but not the fields that widen what agents may do, and
// never write through a link that leaves the harness.

import { lstat, mkdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import {
  checkContent,
  listHarness,
  MAX_READ,
  type HarnessFile,
  type HarnessKind,
} from "./files.ts";
import { pluginAt, type HarnessPlaces, type PluginDir, type Scope } from "./places.ts";

export const WritableScope = z
  .enum(["user", "project", "local", "library", "personal"])
  .describe(
    "Where the file goes: user (the user's ~/.claude, every project), project (the project's " +
      "committed files), local (the project's personal CLAUDE.local.md; rules only), " +
      "library (dev-hub's common library plugin, loaded into every session dev-hub starts) " +
      "or personal (the project's personal library plugin in dev-hub, loaded only into this " +
      "project's sessions, never in its repo); library and personal take skills and agents " +
      "only, named <plugin>:<name> there.",
  );
export type WritableScope = z.infer<typeof WritableScope>;

/**
 * Frontmatter fields that grant tools, permissions, hooks, servers or a
 * name another file answers to: only the user changes them. `<<` is a YAML
 * merge key, which some parsers expand into any of the others.
 */
export const WIDENING: Record<HarnessKind, string[]> = {
  skill: ["name", "allowed-tools", "hooks", "<<"],
  agent: [
    "name",
    "tools",
    "disallowedTools",
    "permissionMode",
    "hooks",
    "mcpServers",
    "skills",
    "<<",
  ],
  rule: [],
};

/** A skill's `!`command`` lines run a shell command when the skill loads. */
const SHELL_LINE = /!`[^`]*`/g;
const shellLines = (text: string) => JSON.stringify(text.match(SHELL_LINE) ?? []);

const NAME = /^[a-z0-9-]{1,64}$/;
const RULE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

export type Change = "created" | "edited" | "deleted";

export function emitChanged(ctx: VerbContext, projectId: string, path: string, change: Change) {
  ctx.emit({ type: "harness.changed", projectId, path, change });
}

/** The plugin folder new files of a library scope go to. */
function library(places: HarnessPlaces, scope: "library" | "personal"): PluginDir {
  const plugin = pluginAt(places, scope);
  if (plugin) return plugin;
  throw new VerbFailure(
    scope === "library"
      ? "dev-hub's library is off or its plugin.json is broken, so nothing can go there"
      : "the project's personal library isn't loaded (the library is off or its plugin.json " +
          "is broken; library.personal says why), so nothing can go there",
  );
}

const isLibrary = (scope: WritableScope): scope is "library" | "personal" =>
  scope === "library" || scope === "personal";

/** Where a new file of `kind` named `name` goes in `scope`, and the name its checks use. */
export function newFilePath(
  kind: HarnessKind,
  scope: WritableScope,
  name: string,
  project: string,
  places: HarnessPlaces,
): { path: string; checkName: string } {
  if (isLibrary(scope) && kind === "rule") {
    throw new VerbFailure("a library holds skills and agents; a rule goes in user or project");
  }
  const claudeDir =
    scope === "user"
      ? places.claudeHome
      : isLibrary(scope)
        ? library(places, scope).path
        : join(project, ".claude");
  if (kind === "rule") {
    if (name === "CLAUDE.local.md" || scope === "local") {
      if (name !== "CLAUDE.local.md" || scope !== "local") {
        throw new VerbFailure("the local scope holds one rule, CLAUDE.local.md, and only there");
      }
      return { path: join(project, "CLAUDE.local.md"), checkName: name };
    }
    if (name === "CLAUDE.md") {
      return { path: join(scope === "user" ? claudeDir : project, "CLAUDE.md"), checkName: name };
    }
    const file = name.endsWith(".md") ? name : `${name}.md`;
    if (!file.split("/").every((s) => RULE_SEGMENT.test(s) && s !== "." && s !== "..")) {
      throw new VerbFailure(
        `"${name}" is not a rule name: use CLAUDE.md, or a file under .claude/rules such as ` +
          `testing or ui/tokens (letters, digits, . _ - and / between folders)`,
      );
    }
    return { path: join(claudeDir, "rules", file), checkName: file };
  }
  if (scope === "local") {
    throw new VerbFailure(`a ${kind} can't go in the local scope; use user or project`);
  }
  if (!NAME.test(name)) {
    throw new VerbFailure(
      `"${name}" is not a ${kind} name: lowercase letters, digits and hyphens (at most 64)`,
    );
  }
  return kind === "skill"
    ? { path: join(claudeDir, "skills", name, "SKILL.md"), checkName: name }
    : { path: join(claudeDir, "agents", `${name}.md`), checkName: name };
}

/** Refuses content harness.list would report a problem in, or that is too big. */
function assertValid(kind: HarnessKind, content: string, checkName: string) {
  if (Buffer.byteLength(content) > MAX_READ) {
    throw new VerbFailure(`the content is over the ${MAX_READ}-byte limit`);
  }
  const checked = checkContent(kind, content, checkName);
  if (checked.problems.length > 0) {
    throw new VerbFailure(
      `not written, the ${kind} would be broken: ${checked.problems.join("; ")}`,
    );
  }
  return checked;
}

/** Refuses an agent caller a change to any widening field (or skill shell line) between `before` and `after`. */
function assertNotWidening(
  ctx: VerbContext,
  kind: HarnessKind,
  before: { frontmatter: Record<string, unknown> | null; text: string },
  after: { frontmatter: Record<string, unknown> | null; text: string },
) {
  if (ctx.caller !== "agent") return;
  const changed = WIDENING[kind].filter(
    (f) => JSON.stringify(before.frontmatter?.[f]) !== JSON.stringify(after.frontmatter?.[f]),
  );
  if (kind === "skill" && shellLines(before.text) !== shellLines(after.text)) {
    changed.push("!`command` lines");
  }
  if (changed.length > 0) {
    throw new VerbFailure(
      `${changed.join(", ")} decide what agents may do, so only the user changes them; ` +
        `ask them to make this change in dev-hub`,
    );
  }
}

const realOr = (path: string) => realpath(path).catch(() => path);

const isInside = (dir: string, path: string) =>
  path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** The real path of `path`, or of its nearest existing folder for a file not made yet. */
async function realTarget(path: string): Promise<string> {
  let at = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(await realpath(at), ...rest);
    } catch {
      const up = dirname(at);
      if (up === at) return path;
      rest.unshift(basename(at));
      at = up;
    }
  }
}

/** Whether `path`, resolved through links as far as it exists, lies inside the project's folder. */
export async function isInsideProject(path: string, project: string): Promise<boolean> {
  return isInside(await realOr(project), await realTarget(path));
}

/**
 * Refuses an agent caller a target that is itself a link (it could point at a
 * settings file or a hook) or whose folder resolves outside the project,
 * ~/.claude and the library.
 */
async function assertInHarness(
  ctx: VerbContext,
  path: string,
  project: string,
  places: HarnessPlaces,
) {
  if (ctx.caller !== "agent") return;
  const folder = await realTarget(dirname(path));
  const real = await realTarget(path);
  const roots = await Promise.all(
    [places.claudeHome, project, ...(places.plugins ?? []).map((p) => p.path)].map(realOr),
  );
  if (real !== join(folder, basename(path)) || !roots.some((root) => isInside(root, real))) {
    throw new VerbFailure(`${path} links to a place outside the harness; change it in dev-hub`);
  }
}

const NOT_WRITABLE: Partial<Record<Scope, string>> = {
  managed: "the managed policy's files belong to your organization; dev-hub doesn't change them",
  parent: "a CLAUDE.md in a folder above the project isn't changed from here; edit it in place",
};

/** The listed file at `path`, refused when it isn't one dev-hub may change. */
async function writableFile(
  path: string,
  project: string,
  places: HarnessPlaces,
): Promise<HarnessFile> {
  const file = (await listHarness(project, places)).find((f) => f.path === path);
  if (!file) {
    throw new VerbFailure(
      `${path} is not among this project's skills, agents and rules (harness.list lists them); it may have been moved or deleted`,
    );
  }
  const why = NOT_WRITABLE[file.scope];
  if (why) throw new VerbFailure(`${path}: ${why}`);
  return file;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function listed(path: string, project: string, places: HarnessPlaces) {
  const file = (await listHarness(project, places)).find((f) => f.path === path);
  if (!file) throw new Error(`${path} was written but harness.list doesn't find it`);
  return file;
}

export async function createFile(
  ctx: VerbContext,
  input: { kind: HarnessKind; scope: WritableScope; name: string; content: string },
  project: string,
  places: HarnessPlaces,
): Promise<HarnessFile> {
  const { path, checkName } = newFilePath(input.kind, input.scope, input.name, project, places);
  const checked = assertValid(input.kind, input.content, checkName);
  if (input.kind !== "rule") {
    const declared = checked.frontmatter?.name;
    if (declared !== undefined && declared !== input.name) {
      throw new VerbFailure(
        `the frontmatter name ${JSON.stringify(declared)} doesn't match the ${input.kind}'s name "${input.name}"`,
      );
    }
  }
  assertNotWidening(
    ctx,
    input.kind,
    // The name of a new file is checked below, against the names already taken.
    { frontmatter: { name: checked.frontmatter?.name }, text: "" },
    { frontmatter: checked.frontmatter, text: input.content },
  );
  if (await exists(path)) throw new VerbFailure(`${path} already exists; edit that file instead`);
  if (ctx.caller === "agent" && input.kind !== "rule") {
    // A new skill or agent of a taken name could win over the user's own (see harness.list).
    // The library's are namespaced by its plugin, so they take only names of their own.
    const listedName = isLibrary(input.scope)
      ? `${library(places, input.scope).name}:${checked.name}`
      : checked.name;
    const taken = (await listHarness(project, places)).find(
      (f) => f.kind === input.kind && f.name === listedName,
    );
    if (taken) {
      throw new VerbFailure(
        `a ${input.kind} named ${checked.name} exists at ${taken.path}; only the user may add ` +
          `another of the same name, as one would override the other`,
      );
    }
  }
  await assertInHarness(ctx, path, project, places);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, input.content, { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      throw new VerbFailure(`${path} already exists; edit that file instead`);
    }
    throw e;
  }
  return listed(path, project, places);
}

export async function writeFileContent(
  ctx: VerbContext,
  input: { path: string; content: string; previous?: string | undefined },
  project: string,
  places: HarnessPlaces,
): Promise<HarnessFile> {
  const path = resolve(input.path);
  const file = await writableFile(path, project, places);
  await assertInHarness(ctx, path, project, places);
  const current = await readFile(path, "utf8").catch(() => "");
  if (input.previous !== undefined && current !== input.previous) {
    throw new VerbFailure(`${path} changed since you read it; read it again and redo the change`);
  }
  const checkName =
    file.kind === "skill"
      ? basename(dirname(path))
      : file.kind === "agent"
        ? basename(path, ".md")
        : file.name;
  const checked = assertValid(file.kind, input.content, checkName);
  assertNotWidening(
    ctx,
    file.kind,
    { frontmatter: checkContent(file.kind, current, checkName).frontmatter, text: current },
    { frontmatter: checked.frontmatter, text: input.content },
  );
  await writeFile(path, input.content);
  return listed(path, project, places);
}

/** Deletes a listed file, or a skill's whole folder (only the link when it is one); returns what went. */
export async function deleteFile(
  path: string,
  project: string,
  places: HarnessPlaces,
): Promise<string> {
  const file = await writableFile(resolve(path), project, places);
  if (file.kind === "skill") {
    const folder = dirname(file.path);
    if ((await lstat(folder)).isSymbolicLink()) await unlink(folder);
    else await rm(folder, { recursive: true });
    return folder;
  }
  await unlink(file.path);
  return file.path;
}
