// Changing one value in one Claude Code settings file, in place: the rest of
// the file and its key order stay, its indent is kept, and the result must
// pass Claude Code's settings schema (settings-schema.ts) where it changed.

import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import type { HarnessPlaces } from "./places.ts";
import { settingsPaths } from "./settings.ts";
import { settingsSchemaJson } from "./settings-schema.ts";
import type { WritableScope } from "./edit.ts";

let schema: z.ZodType | undefined;

/** Claude Code's settings schema as zod, built on first use. */
function settingsSchema(): z.ZodType {
  if (!schema) {
    const json = structuredClone(settingsSchemaJson());
    // zod reads `$defs` refs under its default (2020-12) dialect, not draft-07's.
    delete json.$schema;
    schema = z.fromJSONSchema(json as Parameters<typeof z.fromJSONSchema>[0]);
  }
  return schema;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

export type SettingChange = { value: unknown } | { remove: true };

/**
 * The keys of `segments` as they are in `data`: a key may hold dots itself
 * (a model id in modelOverrides, a plugin in enabledPlugins), so at each
 * level the longest run of segments that is an existing key wins.
 */
function resolveKeys(data: Record<string, unknown>, segments: string[]): string[] {
  const keys: string[] = [];
  let at: unknown = data;
  let i = 0;
  while (i < segments.length) {
    let n = 1;
    if (isObject(at)) {
      for (let m = segments.length - i; m > 1; m--) {
        if (Object.hasOwn(at, segments.slice(i, i + m).join("."))) {
          n = m;
          break;
        }
      }
    }
    const key = segments.slice(i, i + n).join(".");
    keys.push(key);
    at = isObject(at) ? at[key] : undefined;
    i += n;
  }
  return keys;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The value `key` holds in the `scope` settings file now (undefined: not set),
 * and the file's path; reads only (setting proposals show it, ADR 0016).
 */
export async function readSetting(
  project: string,
  places: HarnessPlaces,
  scope: WritableScope,
  key: string,
): Promise<{ path: string; value: unknown }> {
  const path = settingsPaths(project, places).find((p) => p.scope === scope)!.path;
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { path, value: undefined };
    throw e;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw.startsWith("\uFEFF") ? raw.slice(1) : raw);
  } catch {
    throw new VerbFailure(`${path} is not valid JSON; fix it by hand first`);
  }
  if (!isObject(data)) throw new VerbFailure(`${path} is not a JSON object; fix it by hand first`);
  let value: unknown = data;
  for (const s of resolveKeys(data, key.split("."))) value = isObject(value) ? value[s] : undefined;
  return { path, value };
}

/**
 * Sets or removes `key` (dotted, e.g. permissions.defaultMode) in the `scope`
 * settings file; returns its path. With `expected`, refuses when the file no
 * longer holds `expected.value` there (undefined: not set), so a list edited
 * from an old copy doesn't drop items added since.
 */
export async function setSetting(
  project: string,
  places: HarnessPlaces,
  scope: WritableScope,
  key: string,
  change: SettingChange,
  expected?: { value?: unknown },
): Promise<string> {
  const path = settingsPaths(project, places).find((p) => p.scope === scope)!.path;
  if (key.split(".").some((s) => s === "" || FORBIDDEN.has(s))) {
    throw new VerbFailure(`"${key}" is not a settings key: dotted names such as env.FOO`);
  }

  let raw: string | null = null;
  try {
    raw = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const bom = raw?.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = raw === null ? null : raw.slice(bom.length);
  let data: Record<string, unknown> = {};
  if (text !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      throw new VerbFailure(`${path} is not valid JSON (${why}); fix it by hand first`);
    }
    if (!isObject(parsed))
      throw new VerbFailure(`${path} is not a JSON object; fix it by hand first`);
    data = parsed;
  }

  const segments = resolveKeys(data, key.split("."));
  if (expected) {
    let now: unknown = data;
    for (const s of segments) now = isObject(now) ? now[s] : undefined;
    // The settings view can't tell an empty list or object from none.
    const empty = (v: unknown) => v === undefined || same(v, []) || same(v, {});
    if (expected.value === undefined ? !empty(now) : !same(now, expected.value)) {
      throw new VerbFailure(
        `${key} changed in ${path} since you read it; reload the settings and redo the change`,
      );
    }
  }

  // Walk to the object holding the last key, making missing ones on a set.
  const parents: Record<string, unknown>[] = [data];
  let at = data;
  for (const [i, segment] of segments.slice(0, -1).entries()) {
    const next = at[segment];
    if (next === undefined && !("remove" in change)) {
      at[segment] = {};
    } else if (!isObject(next)) {
      if (next === undefined) throw new VerbFailure(`${key} is not set in ${path}`);
      throw new VerbFailure(`${segments.slice(0, i + 1).join(".")} is not an object in ${path}`);
    }
    at = at[segment] as Record<string, unknown>;
    parents.push(at);
  }
  const last = segments.at(-1)!;
  if ("remove" in change) {
    if (!Object.hasOwn(at, last)) throw new VerbFailure(`${key} is not set in ${path}`);
    delete at[last];
    // Drop objects the removal left empty, which set nothing.
    for (let i = parents.length - 1; i > 0 && Object.keys(parents[i]!).length === 0; i--) {
      delete parents[i - 1]![segments[i - 1]!];
    }
  } else {
    at[last] = change.value;
  }

  const result = settingsSchema().safeParse(data);
  if (!result.success) {
    // Only what this change touches: problems elsewhere in the file were there
    // before, and a key newer than the schema is no reason to refuse.
    const touches = (p: string[]) => {
      const n = Math.min(p.length, segments.length);
      return same(p.slice(0, n), segments.slice(0, n));
    };
    const related = result.error.issues.filter((issue) => {
      const p = issue.path.map(String);
      if (issue.code === "unrecognized_keys") {
        return issue.keys.some((k) => same([...p, k].slice(0, segments.length), segments));
      }
      return touches(p);
    });
    if (related.length > 0) {
      const why = related
        .map((i) => `${i.path.join(".") || key}: ${i.message.split("\n")[0]}`)
        .join("; ");
      throw new VerbFailure(`not written, Claude Code's settings schema refuses it: ${why}`);
    }
  }

  const indent = text?.match(/^([ \t]+)"/m)?.[1] ?? "  ";
  const eol = text?.includes("\r\n") ? "\r\n" : "\n";
  const json = JSON.stringify(data, null, indent).replaceAll("\n", eol);
  // Write beside the real file and rename over it: Claude Code reloads settings
  // when they change and must never read half a file. A linked settings file
  // (dotfiles) stays linked.
  await mkdir(dirname(path), { recursive: true });
  const real = await realpath(path).catch(() => path);
  const temp = `${real}.dev-hub-${process.pid}-${Date.now()}.tmp`;
  await writeFile(temp, `${bom}${json}${eol}`);
  try {
    await rename(temp, real);
  } catch (e) {
    await rm(temp, { force: true });
    throw e;
  }
  return path;
}
