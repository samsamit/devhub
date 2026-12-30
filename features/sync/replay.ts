// Local commits put on top of the remote's new ones (docs/specs/branch-sync.md 4.3, ADR 0020):
// computed from commits to commits, so it writes objects only. No folder, index or branch takes
// part, and a conflict leaves nothing to abort.

import { takenCommits } from "@dev-hub/core";
import { blocked, failure, git, gitAtLeast, mustGit, plain, type Repo } from "./git.ts";

/** More local commits than this are the person's to rebase. */
const MOST = 200;

const refused = (reason: string, why: string) =>
  blocked(
    "diverged",
    `Both sides have new commits, and the local ones can't be replayed: ${why}`,
    [],
    reason,
  );

/** Text in and out as UTF-8, whatever the repo's config says commits are written in. */
const UTF8 = ["-c", "i18n.commitEncoding=UTF-8", "-c", "i18n.logOutputEncoding=UTF-8"];

/**
 * How many of `local`'s commits that `remote` doesn't have were once on the remote: reachable
 * from an earlier tip of its branch. Someone removed those there.
 */
export async function droppedByRemote(
  repo: Repo,
  input: { local: string; remote: string; trackingRef: string; seen: readonly (string | null)[] },
): Promise<number> {
  const { local, remote } = input;
  const log = await git(repo.top, [
    "log",
    "--walk-reflogs",
    "--max-count=1000",
    "--format=%H",
    input.trackingRef,
    "--",
  ]);
  const tips = new Set([
    ...(log.ok ? log.out.split("\n") : []),
    ...input.seen.filter((tip) => tip !== null),
  ]);
  tips.delete("");
  const count = async (not: Iterable<string>) =>
    Number(
      await mustGit(repo.top, ["rev-list", "--count", "--ignore-missing", "--stdin"], {
        stdin: [local, `^${remote}`, ...[...not].map((tip) => `^${tip}`), ""].join("\n"),
      }),
    );
  return (await count([])) - (await count(tips));
}

/** The local commits on top of `onto`, as a new tip; a Stop when that isn't clean or allowed. */
export async function replay(
  repo: Repo,
  input: { local: string; onto: string; count: number; remote: string },
): Promise<string> {
  const { top } = repo;
  const { local, onto } = input;
  if (input.count > MOST) throw refused("many", `there are more than ${MOST}`);
  if (!(await gitAtLeast(top, 2, 40))) throw refused("git", "that needs git 2.40 or newer");
  if (!(await git(top, ["merge-base", local, onto])).ok) {
    throw refused("unrelated", "the two histories share no commit");
  }
  const listed = await mustGit(top, [
    "rev-list",
    "--reverse",
    "--topo-order",
    "--parents",
    `${onto}..${local}`,
  ]);
  const commits = listed.split("\n").map((line) => line.split(" "));
  if (commits.some((c) => c.length !== 2))
    throw refused("merge", "there is a merge commit among them");
  for (const [commit] of commits) {
    const raw = await git(top, ["cat-file", "commit", commit!]);
    if (!raw.ok) throw failure("cat-file", raw.err);
    if (/^gpgsig/m.test(raw.out.split("\n\n", 1)[0]!)) {
      throw refused("signed", "one is signed, and a replay drops the signature");
    }
  }
  // Merged there as another commit, and maybe changed or reverted since: that history counts.
  const known = await takenCommits((args, stdin) => git(top, args, { stdin }), {
    theirs: onto,
    own: local,
  });
  if (!known) throw failure("patch-id", "");
  const treeOf = (commit: string) => mustGit(top, ["rev-parse", `${commit}^{tree}`]);
  let tip = onto;
  let tipTree = await treeOf(onto);
  for (const [commit, parent] of commits as [string, string][]) {
    if (known.taken.has(commit)) continue;
    const tree = await mergedTree(top, { commit, parent, tip, remote: input.remote });
    // Nothing of it is left on the remote's; a commit that never had one is kept.
    if (tree === tipTree && (await treeOf(commit)) !== (await treeOf(parent))) continue;
    tip = await recommit(top, commit, tree, tip);
    tipTree = tree;
  }
  return tip;
}

/** The tree of `tip` with `commit`'s change on it; a Stop naming the files that conflict. */
async function mergedTree(
  top: string,
  { commit, parent, tip, remote }: { commit: string; parent: string; tip: string; remote: string },
): Promise<string> {
  const r = await git(top, [
    "merge-tree",
    "--write-tree",
    "-z",
    "--name-only",
    "--no-messages",
    `--merge-base=${parent}`,
    tip,
    commit,
  ]);
  const [tree, ...files] = r.out.split("\0").filter(Boolean);
  if (r.ok && tree) return tree;
  // It answers 1 with the tree and the files for a conflict, and no tree for anything else.
  if (!tree) throw failure("merge-tree", r.err);
  const subject = await mustGit(top, ["log", "-1", "--no-show-signature", "--format=%s", commit]);
  throw blocked(
    "conflict",
    `The local commit ${commit.slice(0, 8)} "${plain(subject, 80)}" conflicts with new commits on ` +
      plain(remote) +
      // Git names none for a folder renamed two ways.
      (files.length ? ` in ${files.length} file${files.length === 1 ? "" : "s"}` : ""),
    files,
  );
}

/** The commit again with another tree and parent: its author, date and message as they were. */
async function recommit(top: string, commit: string, tree: string, parent: string) {
  const r = await git(top, [
    ...UTF8,
    "log",
    "-1",
    "--no-show-signature",
    "--date=raw",
    "--format=%an%x00%ae%x00%ad%x00%B",
    commit,
  ]);
  if (!r.ok) throw failure("log", r.err);
  const [name, email, date, ...rest] = r.out.split("\0");
  // log ends the message with a newline of its own.
  const message = rest.join("\0").replace(/\n$/, "");
  if (r.out.includes("�"))
    throw refused("text", "one has a message or author that isn't valid text");
  return mustGit(top, [...UTF8, "commit-tree", tree, "-p", parent, "-F", "-"], {
    stdin: message,
    env: { GIT_AUTHOR_NAME: name!, GIT_AUTHOR_EMAIL: email!, GIT_AUTHOR_DATE: `@${date}` },
  });
}
