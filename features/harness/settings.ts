// Claude Code's merged settings for a project, read from its settings files
// (P1) on every call. Claude Code merges the files lowest first: the user's
// settings.json, the project's .claude/settings.json, its
// .claude/settings.local.json, then the managed policy. Objects merge key by
// key (so `permissions.defaultMode` and `env.FOO` are settings of their own),
// a later file's value wins, and lists (permission rules, hooks, folders)
// join across files. `env` values can hold secrets, so they are shown only as
// set or empty.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { Scope, type HarnessPlaces } from "./places.ts";
import { describeSetting } from "./settings-schema.ts";

const source = {
  scope: Scope,
  path: z.string().describe("Absolute path of the settings file."),
};

export const settingsFile = z.object({
  ...source,
  state: z
    .enum(["read", "missing", "invalid"])
    .describe("read, missing (no such file) or invalid (Claude Code ignores it; see problems)."),
  problems: z.array(z.string()).describe("Why the file is invalid; empty otherwise."),
});
export type SettingsFile = z.infer<typeof settingsFile>;

export const setting = z.object({
  key: z
    .string()
    .describe("The setting's dotted path, e.g. model, permissions.defaultMode, env.FOO."),
  kind: z
    .enum(["value", "list"])
    .describe("value (the highest file that sets it wins) or list (every file's items join)."),
  value: z.unknown().describe("The value in force; for a list, the joined items without repeats."),
  from: z
    .object(source)
    .nullable()
    .describe("The file whose value wins; null for a list, whose items each name their file."),
  overrides: z
    .array(z.object({ ...source, value: z.unknown().describe("The value that file sets.") }))
    .describe("For a value: the lower files' values it overrides, highest first."),
  entries: z
    .array(
      z.object({
        ...source,
        value: z.unknown().describe("One item of the list."),
        ignored: z
          .string()
          .nullable()
          .describe("Why Claude Code ignores this item; null when it is in force."),
      }),
    )
    .describe("For a list: each item with the file it comes from, lowest file first."),
  description: z
    .string()
    .nullable()
    .describe(
      "What the setting does, from Claude Code's settings schema; null when it isn't there.",
    ),
});
export type Setting = z.infer<typeof setting>;

/** The settings files in Claude Code's merge order, lowest first. */
export function settingsPaths(
  project: string,
  places: HarnessPlaces,
): { scope: Scope; path: string }[] {
  return [
    { scope: "user", path: join(places.claudeHome, "settings.json") },
    { scope: "project", path: join(project, ".claude", "settings.json") },
    { scope: "local", path: join(project, ".claude", "settings.local.json") },
    { scope: "managed", path: join(places.managedDir, "managed-settings.json") },
  ];
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

async function readJson(
  scope: Scope,
  path: string,
): Promise<{ file: SettingsFile; data: Record<string, unknown> | null }> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return { file: { scope, path, state: "missing", problems: [] }, data: null };
  }
  try {
    const data: unknown = JSON.parse(text);
    if (isObject(data)) return { file: { scope, path, state: "read", problems: [] }, data };
    return { file: { scope, path, state: "invalid", problems: ["not a JSON object"] }, data: null };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return {
      file: { scope, path, state: "invalid", problems: [`not valid JSON: ${why}`] },
      data: null,
    };
  }
}

/** Every leaf of a settings object by dotted key; objects nest, anything else (lists too) is a leaf. */
function leaves(data: Record<string, unknown>, prefix = ""): [string, unknown][] {
  return Object.entries(data).flatMap(([k, v]) =>
    // An empty object merges into nothing, so it sets nothing.
    isObject(v) ? leaves(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]],
  );
}

const SECRET = /^env\./;
const mask = (v: unknown) => (v === "" || v === null || v === undefined ? "(empty)" : "(set)");

const MANAGED_ONLY: { flag: string; applies: (key: string) => boolean; why: string }[] = [
  {
    flag: "allowManagedPermissionRulesOnly",
    applies: (key) => /^permissions\.(allow|ask|deny)$/.test(key),
    why: "the managed policy allows only its own permission rules",
  },
  {
    flag: "allowManagedHooksOnly",
    applies: (key) => key.startsWith("hooks."),
    why: "the managed policy allows only its own hooks",
  },
];

/** The settings files and every setting any of them sets, by key. */
export async function mergedSettings(
  project: string,
  places: HarnessPlaces,
): Promise<{ files: SettingsFile[]; settings: Setting[] }> {
  const read = await Promise.all(
    settingsPaths(project, places).map(({ scope, path }) => readJson(scope, path)),
  );
  const managed = read.find((r) => r.file.scope === "managed")?.data ?? {};
  const ignoredWhy = (key: string, scope: Scope) =>
    scope === "managed"
      ? null
      : (MANAGED_ONLY.find((m) => managed[m.flag] === true && m.applies(key))?.why ?? null);

  const byKey = new Map<string, { scope: Scope; path: string; value: unknown }[]>();
  for (const { file, data } of read) {
    if (!data) continue;
    for (const [key, raw] of leaves(data)) {
      const value = SECRET.test(key) ? mask(raw) : raw;
      byKey.set(key, [...(byKey.get(key) ?? []), { scope: file.scope, path: file.path, value }]);
    }
  }

  const settings: Setting[] = [];
  for (const [key, values] of byKey) {
    if (values.every((v) => Array.isArray(v.value))) {
      const entries = values.flatMap((v) =>
        (v.value as unknown[]).map((item) => ({
          scope: v.scope,
          path: v.path,
          value: item,
          ignored: ignoredWhy(key, v.scope),
        })),
      );
      const seen = new Set<string>();
      const value = entries
        .filter((e) => e.ignored === null)
        .map((e) => e.value)
        .filter((item) => {
          const id = JSON.stringify(item);
          return seen.has(id) ? false : (seen.add(id), true);
        });
      settings.push({
        key,
        kind: "list",
        value,
        from: null,
        overrides: [],
        entries,
        description: describeSetting(key),
      });
    } else {
      const [winner, ...rest] = values.toReversed();
      settings.push({
        key,
        kind: "value",
        value: winner!.value,
        from: { scope: winner!.scope, path: winner!.path },
        overrides: rest,
        entries: [],
        description: describeSetting(key),
      });
    }
  }
  settings.sort((a, b) => a.key.localeCompare(b.key));
  return { files: read.map((r) => r.file), settings };
}
