// Small pure helpers the harness views share.

import { stringify } from "yaml";
import type { HarnessFile, HarnessKind, Scope, Setting } from "./types.ts";

export const SCOPE_LABEL: Record<Scope, string> = {
  managed: "Managed",
  user: "Personal",
  parent: "Parent folder",
  project: "Project",
  local: "Local",
  library: "Library",
  personal: "Project library",
};

export const SCOPE_HINT: Record<Scope, string> = {
  managed: "Your organization's managed policy",
  user: "Your own ~/.claude, used in every project",
  parent: "A CLAUDE.md in a folder above the project",
  project: "The project's committed files",
  local: "The project's personal files, usually git-ignored",
  library: "Your library, offered in every session dev-hub starts",
  personal:
    "Your personal library for this project, kept in dev-hub (never in the repo) and offered " +
    "only in this project's sessions",
};

export const KIND_TITLE: Record<HarnessKind, string> = {
  skill: "Skills",
  agent: "Agents",
  rule: "Rules",
};

/**
 * `text` with paths inside `project`'s folder written from its name, e.g.
 * "/home/me/work/api/.claude/skills/x already exists" as "api/.claude/skills/x already exists".
 */
export function inProject(text: string, project: { name: string; path: string }): string {
  const root = project.path.replace(/\/+$/, "");
  if (!root) return text;
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Only where a path starts: at the start of the text or after a space.
  return text.replace(new RegExp(`(^|\\s)${escaped}/`, "g"), `$1${project.name}/`);
}

/** A settings value on one line: strings as they are, anything else as compact JSON. */
export function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value) ?? String(value);
}

/** The last part of a path, for titles. */
export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Scopes dev-hub writes to; the managed policy and folders above stay as they are. */
export const WRITABLE: readonly Scope[] = ["user", "project", "local", "library", "personal"];

export const isWritable = (scope: Scope) => WRITABLE.includes(scope);

/**
 * A new skill or agent file: name and description as frontmatter, then the
 * instructions. A rule is its text alone.
 */
export function composeFile(
  kind: HarnessKind,
  fields: { name: string; description: string; body: string },
): string {
  const body = fields.body.trim() ? `${fields.body.trim()}\n` : "";
  if (kind === "rule") return body;
  const front = stringify({ name: fields.name.trim(), description: fields.description.trim() });
  return `---\n${front}---\n\n${body}`;
}

/**
 * A settings value typed by the user: JSON when it parses ("true", "3",
 * ["Read"]), else the text as a string.
 */
export function parseValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** A value for the settings editor's text box: strings as they are, anything else as JSON. */
export function valueText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") {
    // A string that reads as JSON ("true", "3") is shown quoted so it stays a string.
    return parseValue(value) === value ? value : JSON.stringify(value);
  }
  return JSON.stringify(value, null, 2);
}

/**
 * The name library.copy takes for a file in a place (a library's plugin folder
 * or a project's .claude): its folder under skills/ or its file name under
 * agents/; null for a file it can't copy (an agent in a subfolder).
 */
export function libraryItemName(path: string, place: string): string | null {
  const rel = path.startsWith(`${place}/`) ? path.slice(place.length + 1) : null;
  const match =
    rel && /^(?:skills\/([a-z0-9-]{1,64})\/SKILL\.md|agents\/([a-z0-9-]{1,64})\.md)$/.exec(rel);
  return match ? (match[1] ?? match[2]!) : null;
}

/**
 * A path as people read it: a project's file from the project's name, a file
 * under a home folder from ~, anything else in full.
 */
export function shortPath(path: string, project?: { name: string; path: string }): string {
  const root = project?.path.replace(/\/+$/, "");
  if (project && root && path.startsWith(`${root}/`)) {
    return `${project.name}/${path.slice(root.length + 1)}`;
  }
  return path.replace(/^\/(?:Users\/(?!Shared\/)|home\/)[^/]+(?=\/)/, "~");
}

/** A settings value shaped for reading; SettingsView draws each kind. */
export type Shown =
  | { kind: "text"; text: string; mono?: boolean; note?: string }
  | { kind: "rule"; tool: string; target: string | null }
  | { kind: "hook"; matcher: string | null; commands: string[] }
  | { kind: "list"; items: Shown[] }
  | { kind: "fields"; fields: [string, Shown][] };

const RULE_KEY = /^permissions\.(allow|ask|deny)$/;

/** Claude Code's permission modes by the names the session composer shows. */
export const MODE_NAME: Record<string, string> = {
  default: "Ask before edits",
  acceptEdits: "Accept edits",
  plan: "Plan only",
  auto: "Auto",
  dontAsk: "Don't ask",
  bypassPermissions: "Bypass permissions",
};
const RULE = /^([^(\s]+)(?:\((.*)\))?$/s;
const PATH_LIKE = /^(?:\/|~\/|\.{1,2}\/)/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** One hook as a line: what it runs, then its type when not a command, and its timeout or async. */
function hookText(hook: unknown): string {
  if (!isRecord(hook)) return typeof hook === "string" ? hook : JSON.stringify(hook);
  const { type, command, prompt, url, timeout, async: background, ...rest } = hook;
  const what = command ?? prompt ?? url;
  const head = typeof what === "string" ? what : JSON.stringify(what ?? rest);
  const notes = [
    type !== undefined && type !== "command" ? `${String(type as string)} hook` : null,
    typeof timeout === "number" ? `timeout ${timeout}s` : null,
    background === true ? "async" : null,
  ].filter(Boolean);
  return notes.length > 0 ? `${head} (${notes.join(", ")})` : head;
}

/**
 * `value` (a setting's value, or one item of a list setting) as people read it:
 * booleans as On or Off, a permission rule as its tool and target, a hook as
 * its matcher and commands, lists as items and objects as fields.
 */
export function showValue(key: string, value: unknown): Shown {
  if (value === null || value === undefined) return { kind: "text", text: "Not set" };
  if (typeof value === "boolean") return { kind: "text", text: value ? "On" : "Off" };
  if (key.startsWith("env.")) {
    // harness.settings masks env values as (set) or (empty).
    if (value === "(set)") return { kind: "text", text: "Set (value hidden)" };
    if (value === "(empty)") return { kind: "text", text: "Empty" };
  }
  if (value === "") return { kind: "text", text: "Empty" };
  if (key === "permissions.defaultMode" && typeof value === "string" && MODE_NAME[value]) {
    return { kind: "text", text: MODE_NAME[value], note: value };
  }
  if (typeof value === "string") {
    const rule = RULE_KEY.test(key) ? RULE.exec(value) : null;
    if (rule) return { kind: "rule", tool: rule[1]!, target: rule[2] ?? null };
    return PATH_LIKE.test(value)
      ? { kind: "text", text: value, mono: true }
      : { kind: "text", text: value };
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return { kind: "text", text: value.toString() };
  }
  if (Array.isArray(value)) return { kind: "list", items: value.map((v) => showValue(key, v)) };
  if (!isRecord(value)) return { kind: "text", text: JSON.stringify(value) ?? "" };
  if (key.startsWith("hooks.") && Array.isArray(value.hooks)) {
    const commands = (value.hooks as unknown[]).map(hookText);
    const matcher = typeof value.matcher === "string" && value.matcher ? value.matcher : null;
    return { kind: "hook", matcher, commands };
  }
  return {
    kind: "fields",
    fields: Object.entries(value).map(([k, v]) => [k, showValue(`${key}.${k}`, v)]),
  };
}

/** What removing `setting` from `scope`'s file leaves in force, as a sentence. */
export function takesOver(setting: Setting, scope: Scope): string {
  const winner = setting.from?.scope;
  if (winner && winner !== scope) {
    return `The ${SCOPE_LABEL[winner].toLowerCase()} file's value stays in force.`;
  }
  const next = setting.overrides[0];
  if (!next) return "Claude Code's default takes over.";
  if (setting.key.startsWith("env.")) {
    return `The ${SCOPE_LABEL[next.scope].toLowerCase()} file's value takes over.`;
  }
  const shown = showValue(setting.key, next.value);
  const value = shown.kind === "text" ? shown.text : formatValue(next.value);
  return `${value} from the ${SCOPE_LABEL[next.scope].toLowerCase()} file takes over.`;
}

/** The places library.copy copies between, as harness.list scopes them. */
export type Place = "library" | "personal" | "project";

export const PLACE_LABEL: Record<Place, string> = {
  library: "Library",
  personal: "Project library",
  project: "Project's .claude",
};

/** A skill's or agent's name without its `<plugin>:` prefix. */
export const bareName = (name: string) => name.slice(name.indexOf(":") + 1);

const PLUGIN_SCOPES: readonly Scope[] = ["library", "personal"];

/**
 * The other skills or agents Claude Code loads beside `file` under the same
 * name but another prefix: a library item and the project's own `foo` are
 * `dev-hub:foo` and `foo`, both offered, neither overriding the other. Pairs
 * without a plugin (~/.claude and the project) override instead (shadowedBy).
 */
export function sameNameElsewhere(file: HarnessFile, files: readonly HarnessFile[]): HarnessFile[] {
  if (file.kind === "rule") return [];
  const name = bareName(file.name);
  return files.filter(
    (f) =>
      f !== file &&
      f.kind === file.kind &&
      f.scope !== file.scope &&
      bareName(f.name) === name &&
      (PLUGIN_SCOPES.includes(f.scope) || PLUGIN_SCOPES.includes(file.scope)),
  );
}
