// Which repo a project's folder pushes to (pr-state.md 3): its own git remotes, nothing to
// connect. github.com only; gh's `repo set-default` choice first, then upstream, origin, or
// the only one.

import type { Runner } from "./gh.ts";

/** What a project's folder gives: a repo to watch, or why there is none. */
export type RemotePick =
  | { kind: "repo"; repo: string; remote: string }
  | { kind: "noRemote" }
  | { kind: "notGithub"; remotes: string[] }
  | { kind: "several"; remotes: string[] };

/** `owner/name` from a github.com remote URL, or null for any other host or shape. */
export function githubRepo(url: string): string | null {
  const match =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::22)?\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  return match ? `${match[1]}/${match[2]}` : null;
}

/** Reads the folder's remotes with `git` (fetch URLs only) and picks one (section 3). */
export async function pickRemote(git: Runner, folder: string): Promise<RemotePick> {
  let listed;
  try {
    listed = await git(["-C", folder, "remote", "-v"]);
  } catch {
    return { kind: "noRemote" };
  }
  if (listed.code !== 0) return { kind: "noRemote" };
  const remotes = new Map<string, string>();
  for (const line of listed.stdout.split("\n")) {
    const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
    if (match) remotes.set(match[1]!, match[2]!);
  }
  if (remotes.size === 0) return { kind: "noRemote" };
  const github = [...remotes].filter(([, url]) => githubRepo(url) !== null).map(([name]) => name);
  if (github.length === 0) return { kind: "notGithub", remotes: [...remotes.keys()] };
  const repoOf = (name: string): RemotePick => ({
    kind: "repo",
    repo: githubRepo(remotes.get(name)!)!,
    remote: name,
  });
  // gh's own choice (P1): `gh repo set-default` marks the remote with gh-resolved.
  const resolved = await git([
    "-C",
    folder,
    "config",
    "--get-regexp",
    "^remote\\..*\\.gh-resolved$",
  ]).catch(() => undefined);
  for (const line of resolved?.code === 0 ? resolved.stdout.split("\n") : []) {
    const name = /^remote\.(.+)\.gh-resolved\s/.exec(line)?.[1];
    if (name && github.includes(name)) return repoOf(name);
  }
  for (const name of ["upstream", "origin"]) if (github.includes(name)) return repoOf(name);
  if (github.length === 1) return repoOf(github[0]!);
  return { kind: "several", remotes: github };
}
