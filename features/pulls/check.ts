// The owner's read-only check against a real repo (pr-state.md 8, slice 4), through their own
// signed-in gh: `node features/pulls/check.ts owner/name [KEY-123]`. It sends the queries
// pulls sends (a page of the list, then open PRs by id) and prints what dev-hub would show.
// It creates, edits and comments on nothing: every query is a `query`.

import { realGh, signInSource, GhError } from "./gh.ts";
import { keyMatches, line } from "./match.ts";
import { viewOf } from "./poller.ts";
import { ask } from "./queries.ts";

const [repo, key] = process.argv.slice(2);
if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  console.error("usage: node features/pulls/check.ts owner/name [KEY-123]");
  process.exit(2);
}

try {
  const now = Date.now();
  const list = await ask(
    realGh,
    repo,
    { list: { first: 50, after: null }, ids: [], viewer: true },
    now,
  );
  const flags = list.viewer ?? { mine: [], asked: [] };
  console.log(
    `yours: ${flags.mine.map((n) => `#${n}`).join(", ") || "none"}; asked of you: ${flags.asked.map((n) => `#${n}`).join(", ") || "none"}`,
  );
  console.log(`account: ${list.login} (${(await signInSource(realGh)) ?? "gh's own login"})`);
  console.log(
    `default branch: ${list.defaultBranch}; ${list.prs.length} PRs read, more: ${list.hasNextPage}`,
  );
  const open = list.prs.filter((pr) => pr.state === "OPEN").slice(0, 20);
  const byId = await ask(realGh, repo, { ids: open.map((pr) => pr.nodeId) }, Date.now());
  console.log(
    `budget: ${byId.budget?.remaining} points left, the two queries cost ${(list.budget?.cost ?? 0) + (byId.budget?.cost ?? 0)}`,
  );
  console.log(`\nopen PRs with checks and review (${byId.details.length}):`);
  for (const { pr, detail } of byId.details) {
    console.log(
      `  ${line(
        viewOf({
          ...pr,
          repo,
          detail,
          mine: flags.mine.includes(pr.number),
          asked: flags.asked.includes(pr.number),
        }),
        Date.now(),
      )}  [${pr.head}]`,
    );
  }
  if (key) {
    const hits = list.prs.filter((pr) => keyMatches(key, pr));
    console.log(
      `\n${key} in the latest 50: ${hits.map((pr) => `#${pr.number} ${pr.head}`).join(", ") || "none"}`,
    );
  }
} catch (error) {
  if (error instanceof GhError) {
    console.error(`GitHub can't be read: ${JSON.stringify(error.failure)}`);
    process.exit(1);
  }
  throw error;
}
