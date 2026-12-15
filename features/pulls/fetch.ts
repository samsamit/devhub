// The one git command pulls runs that reaches GitHub (docs/specs/pr-session.md 3): fetching a
// PR's head commit into the project's repo, for a checkout. Read-only on GitHub; locally it
// adds objects and no ref or branch. It goes over https to the repo pulls reads, signed in by
// the person's `gh` as git's credential helper: dev-hub never sees the token.
// A session may have edited the repo's .git/config, where a proxy, `sslVerify` or a rewritten URL
// for github.com would hand that token to someone else. So the fetch runs in an empty git folder
// of its own, which only writes its objects into the repo's.

import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandError, runPersonCommand, VerbFailure } from "@dev-hub/core";

const TIMEOUT_MS = 120_000;
/** The newest branches of the repo told to GitHub, so it sends only what is missing. */
const HAVES = 200;

/** What gh signs in with and how it gets out, besides the cut environment core gives a command. */
const GH_ENV = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_CONFIG_DIR",
  "XDG_CONFIG_HOME",
  // The person's proxy, which gh reads the PR through.
  "HTTPS_PROXY",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
  "SSL_CERT_FILE",
] as const;

/**
 * No command runs but gh: no hook, fsmonitor or other ref source; no other credential helper, no
 * askpass program or prompt; https only.
 */
const SAFE = [
  "core.fsmonitor=false",
  "core.hooksPath=/dev/null",
  "core.alternateRefsCommand=true",
  "credential.helper=",
  "credential.helper=!gh auth git-credential",
].flatMap((setting) => ["-c", setting]);
const SAFE_ENV = {
  GIT_ALLOW_PROTOCOL: "https",
  GIT_ASKPASS: "",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_LAZY_FETCH: "1",
  // A refs/replace of the repo's would answer for the commit with another.
  GIT_NO_REPLACE_OBJECTS: "1",
};

export type FetchHead = (input: {
  folder: string;
  repo: string;
  number: number;
  commit: string;
}) => Promise<void>;

/** Makes sure the project's repo has the PR's head commit; fetches only when it doesn't. */
export const fetchHead =
  (run: typeof runPersonCommand = runPersonCommand): FetchHead =>
  async ({ folder, repo, number, commit }) => {
    const git = async (args: string[], env: Record<string, string> = {}, cwd = folder) => {
      try {
        return await run({
          command: "git",
          args: [...SAFE, ...args],
          cwd,
          env: { ...SAFE_ENV, ...env },
          timeoutMs: TIMEOUT_MS,
          // No program of the project's own stands in for git or gh.
          notUnder: [folder],
        });
      } catch (error) {
        if (!(error instanceof CommandError)) throw error;
        throw new VerbFailure(`git ${args[0]} failed: ${error.message}`);
      }
    };
    const has = async () => (await git(["cat-file", "-e", `${commit}^{commit}`])).code === 0;
    if (await has()) return;
    const signIn = Object.fromEntries(
      GH_ENV.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
    );
    const url = `https://github.com/${repo}.git`;
    const own = await mkdtemp(join(tmpdir(), "dev-hub-fetch-"));
    const fetched = await (async () => {
      const objects = await emptyRepo(own, git);
      return git(
        [
          // Over https though the person's own config may turn github.com into ssh: the longest
          // rewrite wins, and this one changes nothing.
          "-c",
          `url.${url}.insteadOf=${url}`,
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-write-fetch-head",
          "--no-recurse-submodules",
          "--no-auto-maintenance",
          url,
          `refs/pull/${number}/head`,
        ],
        { ...signIn, GIT_DIR: own, GIT_OBJECT_DIRECTORY: objects },
        own,
      );
    })().finally(() => rm(own, { recursive: true, force: true }));
    const { code, stderr } = fetched;
    if (code !== 0) {
      const why = stderr.trim().split("\n").at(-1)?.slice(0, 300);
      throw new VerbFailure(`git couldn't fetch #${number} from ${repo}${why ? `: ${why}` : ""}`);
    }
    if (!(await has())) {
      throw new VerbFailure(`#${number} got new commits meanwhile; try again in half a minute`);
    }
  };

type Git = (args: string[]) => Promise<{ code: number | null; stdout: string }>;

/**
 * Makes `own` a git folder with no config, hooks or remotes of the repo's, only its newest
 * commits (and where a shallow clone ends), and gives the repo's object folder.
 */
async function emptyRepo(own: string, git: Git): Promise<string> {
  const pathOf = async (name: string) => {
    const r = await git(["rev-parse", "--path-format=absolute", "--git-path", name]);
    if (r.code !== 0) throw new VerbFailure("the project's folder isn't a git repo");
    return r.stdout.replace(/\n$/, "");
  };
  const objects = await pathOf("objects");
  const shallow = await pathOf("shallow");
  const refs = await git([
    "for-each-ref",
    "--sort=-committerdate",
    `--count=${HAVES}`,
    "--format=%(objectname)",
    "refs/heads",
    "refs/remotes",
  ]);
  const commits = new Set(refs.code === 0 ? refs.stdout.split("\n").filter(Boolean) : []);
  await mkdir(join(own, "refs"));
  await writeFile(join(own, "HEAD"), "ref: refs/heads/none\n");
  await writeFile(join(own, "config"), "[core]\n\trepositoryformatversion = 0\n\tbare = true\n");
  await writeFile(
    join(own, "packed-refs"),
    [...commits].map((sha, i) => `${sha} refs/have/${String(i).padStart(3, "0")}\n`).join(""),
  );
  if (existsSync(shallow)) await copyFile(shallow, join(own, "shallow"));
  return objects;
}
