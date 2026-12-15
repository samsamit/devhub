// Link field values (spec 3): an http(s) URL, a path relative to the project
// folder with no `..`, or a path inside Claude Code's plans folder. A value is
// checked when it is written, on real paths (symlinks followed, nothing outside
// the two folders), and resolved when it is shown; dev-hub never reads the file.

import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { VerbFailure } from "@dev-hub/core";
import type { LinkInfo } from "./contract.ts";

/** The two folders a path may point into. */
export type LinkPlaces = { project: string; plans: string };

const URL_START = /^https?:\/\//i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** Control characters, newlines included: a link is one line. */
// oxlint-disable-next-line no-control-regex
export const CONTROL = /[\u0000-\u001f\u007f]/;

/** The real path: the path itself when it exists, else its nearest existing folder's plus the rest. */
function real(path: string): string {
  const rest: string[] = [];
  let at = resolve(path);
  while (true) {
    try {
      return join(realpathSync(at), ...rest.toReversed());
    } catch {
      const up = dirname(at);
      if (up === at) return path;
      rest.push(basename(at));
      at = up;
    }
  }
}

const inside = (path: string, folder: string) =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** `~` and `~/…` as the user's home. */
const expandHome = (path: string) =>
  path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;

/**
 * The value to store for a link, or a refusal. A path in the project is kept
 * relative to it; a path in the plans folder is kept absolute. A file that
 * doesn't exist yet is allowed (an agent may link the plan it is writing).
 */
export function checkLink(value: string, places: LinkPlaces): string {
  const text = value.trim();
  if (CONTROL.test(text)) throw new VerbFailure("a link is one line, without control characters");
  if (URL_START.test(text)) {
    try {
      new URL(text);
    } catch {
      throw new VerbFailure(`"${text}" isn't a valid URL`);
    }
    return text;
  }
  if (SCHEME.test(text)) {
    throw new VerbFailure(`a link may be an http(s) URL or a path; "${text}" is neither`);
  }
  const path = expandHome(text);
  if (!isAbsolute(path) && path.split(/[\\/]/).includes("..")) {
    throw new VerbFailure(`a path in the project may not contain "..": "${text}"`);
  }
  const target = real(resolve(places.project, path));
  const project = real(places.project);
  if (inside(target, project) && target !== project) {
    return relative(project, target).split(sep).join("/");
  }
  if (inside(target, real(places.plans))) return target;
  throw new VerbFailure(
    `"${text}" is outside the project and Claude Code's plans folder (${places.plans}); ` +
      "a link is an http(s) URL, a path in the project, or a path in the plans folder",
  );
}

/** How a stored link value resolves now. */
export function describeLink(value: string, places: LinkPlaces): LinkInfo {
  if (URL_START.test(value)) return { kind: "url", path: null, found: true };
  const absolute = resolve(places.project, value);
  const kind = inside(real(absolute), real(places.plans)) ? "plan" : "project";
  return { kind, path: absolute, found: existsSync(absolute) };
}
