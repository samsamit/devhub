// One sync of one project (docs/specs/branch-sync.md 4): fetch, compare, and move the branch when
// that is safe. It keeps nothing: the engine stores what it answers.

import type { Move } from "./contract.ts";
import { connectionOf, remotesOf } from "./connection.ts";
import {
  blocked,
  busy,
  commitOf,
  failure,
  git,
  limits,
  mustGit,
  plain,
  repoOf,
  Stop,
  withoutSignIn,
  type Repo,
} from "./git.ts";
import { checkFolder, move, type Plan } from "./move.ts";
import { droppedByRemote, replay } from "./replay.ts";
import type { Row } from "./store.ts";

export type Outcome = {
  ahead: number | null;
  behind: number | null;
  /** The remote's tip, once fetched. */
  remoteTip: string | null;
  moved: Omit<Move, "at"> | null;
  /** Why it ended early; null when the branch has all the remote has. */
  stop: Stop | null;
};

export type PassEnv = {
  folder: string;
  row: Row;
  /** Throws a Stop when a session is at work in the work tree. */
  sessions: (repo: Repo) => Promise<void>;
  /** Runs the work once nothing else syncs this repo. */
  alone: <T>(repo: Repo, work: () => Promise<T>) => Promise<T>;
  /** Throws once sync was stopped, switched off or set anew: what a fetch brought changes nothing then. */
  alive: () => void;
  /** Tells the engine a move is under way, which `stop` waits for. */
  moving: <T>(work: () => Promise<T>) => Promise<T>;
};

const UNREACHABLE =
  /could not resolve host|connection (?:timed out|refused|reset|closed)|operation timed out|network is (?:unreachable|down)|no route to host|failed to connect|couldn't connect|took longer than|early eof|the remote end hung up|returned error: 5\d\d/i;
const SIGN_IN =
  /permission denied|authentication failed|could not read (?:username|password)|terminal prompts disabled|invalid username|host key verification failed|repository not found|returned error: 40[13]|access denied/i;
const NO_BRANCH = /couldn't find remote ref/i;
const NO_REPO = /does not appear to be a git repository|repository '.*' does not exist/i;

/** What a failed fetch means (4.2, Errors), with the line of git's that says so. */
function fetchFailure(remote: string, branch: string, stderr: string): Stop {
  const line = (about: RegExp) =>
    plain(withoutSignIn(stderr.split("\n").find((l) => about.test(l)) ?? "").trim());
  if (NO_BRANCH.test(stderr)) {
    return blocked("missing", `${remote} has no branch ${branch}`);
  }
  if (UNREACHABLE.test(stderr)) {
    return new Stop("unreachable", `${remote} can't be reached: ${line(UNREACHABLE)}`);
  }
  if (SIGN_IN.test(stderr)) {
    return blocked("signIn", `git can't sign in to ${remote}: ${line(SIGN_IN)}`);
  }
  if (NO_REPO.test(stderr)) return blocked("missing", `${remote} isn't there: ${line(NO_REPO)}`);
  return failure("fetch", stderr);
}

export async function pass(env: PassEnv): Promise<Outcome> {
  const { setting, pin } = env.row;
  const { remote, branch } = setting;
  const outcome: Outcome = { ahead: null, behind: null, remoteTip: null, moved: null, stop: null };
  try {
    const repo = await repoOf(env.folder);
    if (!repo) throw blocked("missing", "The project folder isn't in a git work tree");
    if (!remote || !branch) throw blocked("missing", "No remote and branch are set");
    await env.alone(repo, () => inRepo(env, repo, remote, branch, pin, outcome));
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    outcome.stop = error;
  }
  return outcome;
}

async function inRepo(
  env: PassEnv,
  repo: Repo,
  remote: string,
  branch: string,
  pin: string | null,
  outcome: Outcome,
): Promise<void> {
  const { top } = repo;
  // Git allows characters in a name that would fool a reader.
  const shown = { remote: plain(remote), branch: plain(branch) };
  env.alive();
  if (!(await remotesOf(top)).has(remote)) {
    throw blocked("missing", `The repo has no remote ${shown.remote}`);
  }
  if ((await connectionOf(top, remote)).pin !== pin) {
    throw blocked(
      "connection",
      `How the repo connects to ${shown.remote} changed since the setting was saved`,
    );
  }
  const ref = `refs/heads/${branch}`;
  const theirs = `refs/remotes/${remote}/${branch}`;
  if (!(await commitOf(top, ref))) {
    throw blocked("missing", `There is no local branch ${shown.branch}`);
  }
  // Another name for a branch (an alias kept after a rename): moving it would move that one, which
  // may be checked out elsewhere.
  for (const name of [ref, theirs]) {
    const alias = await git(top, ["symbolic-ref", "--quiet", name]);
    if (alias.ok) {
      const short = (full: string) => plain(full.trim().replace(/^refs\/(?:heads|remotes)\//, ""));
      throw blocked(
        "missing",
        `${short(name)} is only another name for ${short(alias.out)}; choose that branch instead`,
      );
    }
  }
  const before = await commitOf(top, theirs);
  const fetched = await git(
    top,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-prune",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      "--no-auto-maintenance",
      // Only the ref named here: the repo's own refspecs could write local branches (a mirror).
      "--refmap=",
      "--",
      remote,
      `+${ref}:${theirs}`,
    ],
    { timeoutMs: limits.fetch },
  );
  env.alive();
  if (!fetched.ok) throw fetchFailure(shown.remote, shown.branch, fetched.err);

  const [from, to] = [await commitOf(top, ref), await commitOf(top, theirs)];
  if (!from || !to) throw busy("The branch changed meanwhile; trying again soon");
  const counts = await mustGit(top, ["rev-list", "--left-right", "--count", `${from}...${to}`]);
  const [ahead, behind] = counts.split(/\s+/).map(Number) as [number, number];
  Object.assign(outcome, { ahead, behind, remoteTip: to });
  const dropped =
    ahead > 0
      ? await droppedByRemote(repo, {
          local: from,
          remote: to,
          trackingRef: theirs,
          seen: [env.row.remoteTip, before],
        })
      : 0;
  // Remembered as it was before, while local has them: a later sync must still know.
  if (dropped > 0) outcome.remoteTip = env.row.remoteTip ?? before;
  if (behind === 0) return;
  let plan: Plan = {
    ref,
    from,
    to,
    message: `dev-hub sync: fast-forward to ${remote}/${branch}`,
  };
  if (ahead > 0) {
    if (dropped > 0) {
      throw blocked(
        "rewritten",
        `${shown.remote}/${shown.branch} was rewritten: it no longer has ${dropped} of the commits local ` +
          `${shown.branch} got from it`,
      );
    }
    if (!env.row.setting.rebase) {
      throw blocked(
        "diverged",
        `${shown.branch} and ${shown.remote}/${shown.branch} both have new commits (${ahead} local, ${behind} on ${shown.remote})`,
        [],
        "off",
      );
    }
    plan = {
      ref,
      from,
      to: await replay(repo, { local: from, onto: to, count: ahead, remote }),
      message: `dev-hub sync: local commits replayed on ${remote}/${branch}`,
      keep: `refs/dev-hub/before-sync/${branch}`,
    };
  }
  const sessions = () => env.sessions(repo);
  // Looked at first without the lock, so a folder that can't take it is never locked.
  await checkFolder(repo, plan, sessions);
  env.alive();
  await env.moving(() => move(repo, plan, sessions, env.alive));
  outcome.moved = {
    how: ahead > 0 ? "rebase" : "fastForward",
    commits: behind,
    from,
    to: plan.to,
  };
  outcome.behind = 0;
  // Fewer than before when the remote had some already.
  outcome.ahead = Number(await mustGit(top, ["rev-list", "--count", `${to}..${plan.to}`]));
}
