// What sync's setting pins (docs/specs/branch-sync.md 3): the repo's own git config that decides
// where git connects and which programs it runs. A session may edit that file, and sync runs git
// unattended with the person's sign-in, so a changed value stops it until the person saves again.

import { canonicalJson, sha256 } from "@dev-hub/core";
import type { ConnectionLine } from "./contract.ts";
import { git, mustGit, plain, withoutSignIn } from "./git.ts";

const KEYS =
  /^(?:url|http|credential|protocol|filter)\.|^merge\..+\.driver$|^core\.(?:sshcommand|gitproxy|askpass)$|^extensions\.partialclone$|^fetch\.bundleuri$|^lfs\.(?:url$|(?:.+\.)?standalonetransferagent$|customtransfer\.|extension\.)/;
/** A partial clone's: git fetches what is missing from such a remote too, whichever it follows. */
const PROMISOR = ["promisor", "partialclonefilter"];
const REMOTE_KEYS = ["url", "proxy", "proxyauthmethod", "uploadpack", "vcs", "lfsurl", ...PROMISOR];

export type Connection = { lines: ConnectionLine[]; pin: string };

/** Longer values are cut where they are shown. */
const SHOWN = 2_000;

function shown([key, value]: readonly [string, string]): ConnectionLine {
  // A proxy may be named without a scheme.
  const open = withoutSignIn(
    key.endsWith(".proxy") && !value.includes("://") ? value.replace(/^[^/?#\\]*@/, "") : value,
  );
  const name = withoutSignIn(key);
  const header = key.endsWith(".extraheader");
  return {
    key: plain(name),
    value: header ? "(hidden, may hold a secret)" : plain(open, SHOWN),
    hidden: header || open !== value || name !== key || plain(open, Infinity).length > SHOWN,
  };
}

/** The remotes by name, with the URL git fetches from. */
export async function remotesOf(top: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const [key, value] of await configOf(top)) {
    const name = /^remote\.(.+)\.url$/s.exec(key)?.[1];
    if (name && !found.has(name)) found.set(name, value);
  }
  return found;
}

type Entry = readonly [key: string, value: string, scope: string];

/** Every config entry git reads for the repo, its scope beside it; included files too. */
async function configOf(top: string): Promise<Entry[]> {
  const out = await mustGit(top, ["config", "--show-scope", "--includes", "-z", "--list"]);
  const parts = out.split("\0");
  const entries: Entry[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const text = parts[i + 1]!;
    const cut = text.indexOf("\n");
    // A key with no value at all reads as true.
    entries.push([
      cut < 0 ? text : text.slice(0, cut),
      cut < 0 ? "true" : text.slice(cut + 1),
      parts[i]!,
    ]);
  }
  return entries;
}

/** What the repo's own config says of the connection to `remote`, as shown and as pinned. */
export async function connectionOf(top: string, remote: string): Promise<Connection> {
  const local = (await configOf(top)).filter(
    ([, , scope]) => scope === "local" || scope === "worktree",
  );
  /** The remote a key is about and the key's last part; undefined for other keys. */
  const about = (key: string) => /^remote\.(.+)\.([^.]+)$/s.exec(key);
  const remotes = new Set([remote]);
  for (const [key] of local) {
    const m = about(key);
    if (m && PROMISOR.includes(m[2]!)) remotes.add(m[1]!);
  }
  const kept = local
    .filter(([key]) => {
      const m = about(key);
      return m ? remotes.has(m[1]!) && REMOTE_KEYS.includes(m[2]!) : KEYS.test(key);
    })
    .map(([key, value]) => [key, value] as const);
  return { lines: kept.map(shown), pin: sha256(canonicalJson(kept)) };
}

/** The remote a project follows unless told: gh's own choice, upstream, origin, the only one (as pulls). */
export async function pickRemote(top: string): Promise<string | null> {
  const remotes = await remotesOf(top);
  const resolved = (await configOf(top))
    .map(([key]) => /^remote\.(.+)\.gh-resolved$/s.exec(key)?.[1])
    .find((name) => name !== undefined && remotes.has(name));
  if (resolved) return resolved;
  for (const name of ["upstream", "origin"]) if (remotes.has(name)) return name;
  return remotes.size === 1 ? [...remotes.keys()][0]! : null;
}

/** The repo's local branches, the latest used first. */
export async function branchesOf(top: string): Promise<string[]> {
  const out = await mustGit(top, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)",
    "refs/heads",
  ]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((ref) => ref.slice("refs/heads/".length));
}

/** The main branch on that remote as local has it: the remote's HEAD, main or master; never a guess from HEAD. */
export async function pickBranch(
  top: string,
  remote: string | null,
  branches: readonly string[],
): Promise<string | null> {
  if (remote) {
    const prefix = `refs/remotes/${remote}/`;
    const head = await git(top, ["symbolic-ref", "--quiet", `${prefix}HEAD`]);
    const name = head.out.trim();
    if (head.ok && name.startsWith(prefix) && branches.includes(name.slice(prefix.length))) {
      return name.slice(prefix.length);
    }
  }
  return ["main", "master"].find((name) => branches.includes(name)) ?? null;
}
