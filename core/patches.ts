// Which commits of one line of work another has already, as the same change under another hash: what
// a rebase, a cherry-pick or a squash of one commit leaves. Git's own answer (`git cherry`) ignores
// whitespace and where in the file a change is, and lets one commit stand for many. So each match is
// looked at again and counts once: the same change byte for byte, and nothing left to do when it is
// merged into the other. Needs git 2.40; before that the answer is null or nothing taken. Features
// give their own git (its environment and limits).

/** Runs git with these arguments; its output as it came. */
export type RunGit = (args: string[], stdin?: string) => Promise<{ ok: boolean; out: string }>;

export type Taken = {
  /** The commits of `own` that `theirs` doesn't reach, merges left out, the oldest first. */
  commits: string[];
  /** Those of them whose change `theirs` has. */
  taken: ReadonlySet<string>;
};

/** Null when git can't say. `theirs`, `own` and `not` are hashes or full ref names. */
export async function takenCommits(
  run: RunGit,
  { theirs, own, not }: { theirs: string; own: string; not?: string },
): Promise<Taken | null> {
  const side = async (which: "--left-only" | "--right-only") => {
    const how = ["--cherry-mark", which, "--no-merges", "--topo-order", "--reverse"];
    const range = [`${theirs}...${own}`, ...(not ? [`^${not}`] : [])];
    const r = await run(["rev-list", ...how, ...range]);
    return r.ok ? r.out.split("\n").filter(Boolean) : null;
  };
  /** Git marks a commit the other side seems to have with `=`. */
  const marked = (lines: string[]) => lines.filter((l) => l[0] === "=").map((l) => l.slice(1));
  /** The exact change each commit makes, by commit; one that changes nothing has none. */
  const changesOf = async (commits: string[]) => {
    const patches = await run(
      [
        "diff-tree",
        "--stdin",
        "-p",
        "--root",
        "--full-index",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=none",
      ],
      `${commits.join("\n")}\n`,
    );
    const ids = patches.ok ? await run(["patch-id", "--verbatim"], patches.out) : patches;
    if (!ids.ok) return null;
    const lines = ids.out.split("\n").filter(Boolean);
    return new Map(lines.map((l) => l.split(" ")).map(([id, commit]) => [commit!, id!]));
  };

  const lines = await side("--right-only");
  if (!lines) return null;
  const commits = lines.map((l) => l.slice(1));
  const mine = marked(lines);
  if (mine.length === 0) return { commits, taken: new Set() };
  const others = await side("--left-only");
  if (!others) return null;
  const [ownChanges, theirChanges] = [await changesOf(mine), await changesOf(marked(others))];
  if (!ownChanges || !theirChanges) return null;
  /** Whether nothing of `commit`'s change is missing from `match`: the same lines at the same place. */
  const within = async (commit: string, match: string) => {
    const how = ["--write-tree", "--no-messages", `--merge-base=${commit}^`];
    const merged = await run(["merge-tree", ...how, match, commit]);
    const tree = await run(["rev-parse", `${match}^{tree}`]);
    return merged.ok && tree.ok && merged.out.trim() === tree.out.trim();
  };
  const unused = new Set(theirChanges.keys());
  const taken = new Set<string>();
  for (const commit of mine) {
    const id = ownChanges.get(commit);
    for (const match of id ? unused : []) {
      if (theirChanges.get(match) !== id || !(await within(commit, match))) continue;
      unused.delete(match);
      taken.add(commit);
      break;
    }
  }
  return { commits, taken };
}
