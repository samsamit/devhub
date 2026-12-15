// A project's skills, agents and rules as Claude Code finds them (P1): read
// from Claude's own files on every call, nothing stored. Each file carries
// the problems Claude Code would trip on (bad frontmatter, a missing field)
// and, when another file of the same name wins, the path of the winner.

import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { z } from "zod";
import { parseFrontmatter } from "./frontmatter.ts";
import { Scope, type HarnessPlaces, type PluginDir } from "./places.ts";

export const HarnessKind = z
  .enum(["skill", "agent", "rule"])
  .describe(
    "skill (a SKILL.md Claude can load on demand), agent (a subagent definition) or rule " +
      "(CLAUDE.md memory or a .claude/rules file Claude reads as instructions).",
  );
export type HarnessKind = z.infer<typeof HarnessKind>;

export const harnessFile = z.object({
  kind: HarnessKind,
  name: z
    .string()
    .describe("The name Claude knows it by: the skill or agent name, or for a rule its file name."),
  description: z
    .string()
    .nullable()
    .describe(
      "The frontmatter description (what Claude reads to decide when to use it); for a rule, " +
        "which files it applies to when it has `paths`, else its first paragraph as plain text. " +
        "Null when there is none.",
    ),
  scope: Scope,
  path: z.string().describe("Absolute path of the file; pass it to harness.read."),
  problems: z
    .array(z.string())
    .describe("What is wrong with the file as Claude Code reads it; empty when nothing is."),
  shadowedBy: z
    .string()
    .nullable()
    .describe(
      "Path of the file with the same name that Claude uses instead of this one; null when " +
        "this one is in use.",
    ),
});
export type HarnessFile = z.infer<typeof harnessFile>;

/** Which scope wins a name, first wins (Claude Code docs: personal skills beat project ones, project agents beat personal ones). */
const PRECEDENCE: Record<Exclude<HarnessKind, "rule">, Scope[]> = {
  skill: ["user", "project"],
  agent: ["project", "user"],
};

/** Files Claude Code doesn't load at all; they never win a name. */
const unloaded = new WeakSet<HarnessFile>();
const notLoaded = (file: HarnessFile) => (unloaded.add(file), file);

const SCOPE_ORDER: Scope[] = [
  "managed",
  "user",
  "parent",
  "project",
  "local",
  "library",
  "personal",
];
const KIND_ORDER: HarnessKind[] = ["skill", "agent", "rule"];

/** The largest file the harness reads, in bytes; a bigger one is listed with a problem. */
export const MAX_READ = 1024 * 1024;

const SKILL_NAME = /^[a-z0-9-]{1,64}$/;

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function names(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch {
    return [];
  }
}

/** The `.md` files under a folder, at any depth, sorted. */
async function markdownUnder(dir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dir, { recursive: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries.sort()) {
    const path = join(dir, entry);
    if (entry.endsWith(".md") && (await isFile(path))) files.push(path);
  }
  return files;
}

/** A file's text, or the problem that kept it from being read. */
async function readText(path: string): Promise<{ text: string } | { problem: string }> {
  try {
    const { size } = await stat(path);
    if (size > MAX_READ)
      return { problem: `over ${MAX_READ / 1024 / 1024} MB, so it was not read` };
    return { text: await readFile(path, "utf8") };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? String(e);
    return { problem: `can't be read (${code})` };
  }
}

/** The first paragraph of a markdown body that isn't a heading: what Claude uses when a skill has no description. */
function firstParagraph(body: string): string | null {
  for (const block of body.split(/\r?\n\s*\r?\n/)) {
    const para = block.trim();
    if (para && !para.startsWith("#")) return para.replace(/\s+/g, " ");
  }
  return null;
}

/** What a rule says, for its description: its first paragraph of prose, past imports (`@AGENTS.md`), comments and code. */
function ruleSummary(body: string): string | null {
  const prose = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "")
    .replace(/^@\S+[ \t]*$/gm, "");
  const summary = firstParagraph(prose);
  return summary && plainText(summary);
}

/** Inline markdown as plain text: links as their text, no code ticks or emphasis marks. */
function plainText(markdown: string): string {
  // Code spans keep their text as it is (globs, __init__.py): set aside while emphasis goes.
  const code: string[] = [];
  const marked = markdown.replace(
    /`([^`]*)`/g,
    (_, text: string) => `\uE000${code.push(text) - 1}\uE000`,
  );
  return marked
    .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/\uE000(\d+)\uE000/g, (_, i: string) => code[Number(i)] ?? "");
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** What Claude Code makes of a file's text: its name, description and problems. */
export type Checked = {
  name: string;
  description: string | null;
  problems: string[];
  /** The frontmatter's fields; null when there is none or it doesn't parse. */
  frontmatter: Record<string, unknown> | null;
  /** False when Claude Code skips the file entirely, so it wins no name. */
  loaded: boolean;
};

/** A skill's SKILL.md text, in a folder named `folder`. */
export function checkSkill(source: string, folder: string): Checked {
  const parsed = parseFrontmatter(source);
  const fm = parsed.frontmatter;
  const problems = [...parsed.problems];
  const declared = text(fm?.name);
  if (declared && !SKILL_NAME.test(declared)) {
    problems.push("name must be lowercase letters, digits and hyphens (at most 64)");
  }
  const description = text(fm?.description) ?? firstParagraph(parsed.body);
  if (parsed.problems.length === 0 && !description) {
    problems.push("no description, so Claude can't tell when to use it");
  }
  return {
    name: declared ?? folder,
    description,
    problems,
    frontmatter: fm,
    loaded: parsed.problems.length === 0,
  };
}

/** An agent file's text, in a file named `<file>.md`. */
export function checkAgent(source: string, file: string): Checked {
  const parsed = parseFrontmatter(source);
  const fm = parsed.frontmatter;
  const problems = [...parsed.problems];
  if (parsed.problems.length === 0) {
    if (!fm || Object.keys(fm).length === 0) {
      problems.push("no frontmatter; an agent needs name and description");
    } else {
      if (!text(fm.name)) problems.push("no name in the frontmatter");
      if (!text(fm.description)) problems.push("no description in the frontmatter");
    }
  }
  // Claude Code skips an agent without a name and description.
  return {
    name: text(fm?.name) ?? file,
    description: text(fm?.description),
    problems,
    frontmatter: fm,
    loaded: problems.length === 0,
  };
}

/** A rule's text, named `name`. */
export function checkRule(source: string, name: string): Checked {
  const parsed = parseFrontmatter(source);
  const problems = [...parsed.problems];
  let description: string | null = null;
  const paths = parsed.frontmatter?.paths;
  if (paths !== undefined) {
    const list = typeof paths === "string" ? [paths] : paths;
    if (Array.isArray(list) && list.length > 0 && list.every((p) => typeof p === "string")) {
      description = `Applies to files matching ${list.join(", ")}`;
    } else {
      problems.push("paths must be a glob or a list of globs");
    }
  }
  description ??= ruleSummary(parsed.body);
  return { name, description, problems, frontmatter: parsed.frontmatter, loaded: true };
}

/** Checks `source` as a file of `kind`; `name` is the folder (skill), file stem (agent) or rule name. */
export function checkContent(kind: HarnessKind, source: string, name: string): Checked {
  if (kind === "skill") return checkSkill(source, name);
  if (kind === "agent") return checkAgent(source, name);
  return checkRule(source, name);
}

async function readSkill(folder: string, scope: Scope): Promise<HarnessFile> {
  const path = join(folder, "SKILL.md");
  const base = { kind: "skill" as const, scope, path, shadowedBy: null };
  const unreadable = (problem: string) =>
    notLoaded({ ...base, name: basename(folder), description: null, problems: [problem] });
  if (!(await isFile(path))) {
    return unreadable("no SKILL.md in the skill's folder, so Claude doesn't see it");
  }
  const read = await readText(path);
  if ("problem" in read) return unreadable(read.problem);
  const { name, description, problems, loaded } = checkSkill(read.text, basename(folder));
  const file = { ...base, name, description, problems };
  return loaded ? file : notLoaded(file);
}

async function skillsIn(claudeDir: string, scope: Scope): Promise<HarnessFile[]> {
  const root = join(claudeDir, "skills");
  const out: HarnessFile[] = [];
  for (const name of await names(root)) {
    if (name.startsWith(".")) continue;
    const folder = join(root, name);
    if (await isDir(folder)) out.push(await readSkill(folder, scope));
  }
  return out;
}

async function agentsIn(claudeDir: string, scope: Scope): Promise<HarnessFile[]> {
  const out: HarnessFile[] = [];
  for (const path of await markdownUnder(join(claudeDir, "agents"))) {
    const read = await readText(path);
    const stem = basename(path, ".md");
    const checked =
      "text" in read
        ? checkAgent(read.text, stem)
        : { name: stem, description: null, problems: [read.problem], loaded: false };
    const { name, description, problems } = checked;
    const file: HarnessFile = {
      kind: "agent",
      name,
      description,
      scope,
      path,
      problems,
      shadowedBy: null,
    };
    out.push(checked.loaded ? file : notLoaded(file));
  }
  return out;
}

async function readRule(path: string, name: string, scope: Scope): Promise<HarnessFile> {
  const read = await readText(path);
  const { description, problems } =
    "text" in read ? checkRule(read.text, name) : { description: null, problems: [read.problem] };
  return { kind: "rule", name, description, scope, path, problems, shadowedBy: null };
}

/** Each existing file of `candidates` read as a rule named by its path relative to `from`. */
async function rulesAt(candidates: string[], from: string, scope: Scope): Promise<HarnessFile[]> {
  const out: HarnessFile[] = [];
  for (const path of candidates) {
    if (await isFile(path)) out.push(await readRule(path, relative(from, path) || path, scope));
  }
  return out;
}

async function rulesIn(claudeDir: string, from: string, scope: Scope): Promise<HarnessFile[]> {
  return rulesAt(await markdownUnder(join(claudeDir, "rules")), from, scope);
}

/** Folders above the project, nearest first, up to but not the root, where Claude also reads CLAUDE.md. */
function parents(project: string): string[] {
  const out: string[] = [];
  let dir = dirname(project);
  while (dir !== project && dirname(dir) !== dir && out.length < 64) {
    out.push(dir);
    project = dir;
    dir = dirname(dir);
  }
  return out;
}

/** Marks every file Claude doesn't use because another of its kind and name wins. */
function markShadowed(files: HarnessFile[]): void {
  for (const kind of ["skill", "agent"] as const) {
    const rank = (f: HarnessFile) => PRECEDENCE[kind].indexOf(f.scope);
    const byName = new Map<string, HarnessFile[]>();
    for (const f of files) {
      if (f.kind !== kind || unloaded.has(f)) continue;
      byName.set(f.name, [...(byName.get(f.name) ?? []), f]);
    }
    for (const group of byName.values()) {
      if (group.length < 2) continue;
      const winner = group.toSorted((a, b) => rank(a) - rank(b))[0]!;
      for (const f of group) if (f !== winner) f.shadowedBy = winner.path;
    }
  }
}

/**
 * The skills and agents of the plugin folders dev-hub loads, scope library
 * or personal. Claude Code namespaces them by plugin, so they sit beside the
 * project's and the user's own and never override one (checked on Claude
 * Code 2.1.331: `foo`, `dev-hub:foo` and `personal:foo` all load).
 */
export async function pluginFiles(plugins: readonly PluginDir[]): Promise<HarnessFile[]> {
  const groups = await Promise.all(
    plugins.map(async (plugin) => {
      const scope = plugin.place ?? "library";
      const files = [
        ...(await skillsIn(plugin.path, scope)),
        ...(await agentsIn(plugin.path, scope)),
      ];
      return files.map((f) => {
        const named = { ...f, name: `${plugin.name}:${f.name}` };
        return unloaded.has(f) ? notLoaded(named) : named;
      });
    }),
  );
  return groups.flat();
}

/** The project's skills, agents and rules, by kind, then scope, then name. */
export async function listHarness(project: string, places: HarnessPlaces): Promise<HarnessFile[]> {
  const projectClaude = join(project, ".claude");
  const user = places.claudeHome;
  const groups = await Promise.all([
    skillsIn(user, "user"),
    skillsIn(projectClaude, "project"),
    agentsIn(user, "user"),
    agentsIn(projectClaude, "project"),
    rulesAt([join(places.managedDir, "CLAUDE.md")], places.managedDir, "managed"),
    rulesAt([join(user, "CLAUDE.md")], user, "user"),
    rulesIn(user, user, "user"),
    ...parents(project).map((dir) =>
      rulesAt([join(dir, "CLAUDE.md"), join(dir, "CLAUDE.local.md")], dirname(dir), "parent"),
    ),
    rulesAt([join(project, "CLAUDE.md"), join(projectClaude, "CLAUDE.md")], project, "project"),
    rulesIn(projectClaude, project, "project"),
    rulesAt([join(project, "CLAUDE.local.md")], project, "local"),
    pluginFiles(places.plugins ?? []),
  ]);
  const files = groups.flat();
  markShadowed(files);
  return files.toSorted(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      SCOPE_ORDER.indexOf(a.scope) - SCOPE_ORDER.indexOf(b.scope) ||
      a.name.localeCompare(b.name),
  );
}
