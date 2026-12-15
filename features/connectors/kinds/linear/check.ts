// The read-only check against a real Linear workspace (docs/specs/linear.md
// 12.2), for the owner to run with their own key:
//
//   LINEAR_CHECK_KEY=lin_api_… node features/connectors/kinds/linear/check.ts [TEAM_KEY]
//
// It sends only the queries linear sends (client.ts `QUERIES`, every one a
// `query`; never a mutation), and prints for each whether the answer has the
// shape dev-hub expects, its complexity and the rate-limit headers, the
// state types each team uses, and the order `updatedAt` comes back in. The
// key is read from the environment, sent only to Linear, and never printed.

import { request, SHAPES, type Fetch, type MUTATIONS, type Operation } from "./client.ts";

/** What the check may send: never a mutation. */
type Query = Exclude<Operation, (typeof MUTATIONS)[number]>;

type Out = (line: string) => void;

/** Runs the checks; returns whether every answer had the expected shape. */
export async function runCheck(options: {
  key: string;
  fetch: Fetch;
  team?: string;
  out?: Out;
  now?: () => number;
}): Promise<boolean> {
  const out = options.out ?? ((line) => console.log(line));
  const now = options.now ?? Date.now;
  const key = { reveal: () => options.key };
  let ok = true;

  const ask = async (operation: Query, variables: Record<string, unknown> = {}) => {
    try {
      const { data, rate } = await request(options.fetch, key, operation, variables, now, true);
      const checked = SHAPES[operation].safeParse(data);
      const shape = checked.success
        ? "shape as expected"
        : `SHAPE DIFFERS at ${checked.error.issues[0]?.path.join(".") || "(root)"}: ` +
          `${checked.error.issues[0]?.message}`;
      if (!checked.success) ok = false;
      out(
        `${operation}: ${shape}; complexity ${rate.complexity ?? "?"}; ` +
          `requests ${rate.remaining ?? "?"}/${rate.limit ?? "?"} left`,
      );
      return data as any;
    } catch (error) {
      ok = false;
      out(`${operation}: FAILED: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  };

  const viewer = await ask("Viewer");
  if (!viewer) return false;
  out(`  key of ${viewer.viewer.name} in workspace ${viewer.organization.name}`);

  const teams = await ask("Teams");
  if (!teams) return false;
  for (const team of teams.teams.nodes) {
    const types = [...new Set(team.states.nodes.map((s: { type: string }) => s.type))];
    out(`  team ${team.key} (${team.name}): state types ${types.join(", ")}`);
  }

  const chosen =
    teams.teams.nodes.find((t: { key: string }) => t.key === options.team) ?? teams.teams.nodes[0];
  if (!chosen) {
    out("  the key lists no team; nothing more to check");
    return ok;
  }
  out(`  issues of team ${chosen.key}:`);
  const since = new Date(now() - 30 * 24 * 3_600_000).toISOString();
  const changed = await ask("Issues", {
    filter: { team: { id: { eq: chosen.id } }, updatedAt: { gt: since } },
    first: 50,
    after: null,
    includeArchived: true,
  });
  if (changed) {
    const times: string[] = changed.issues.nodes.map((i: { updatedAt: string }) => i.updatedAt);
    const sorted = times.toSorted();
    const order =
      times.length < 2
        ? "too few to tell"
        : times.join() === sorted.join()
          ? "oldest first"
          : times.join() === sorted.toReversed().join()
            ? "newest first"
            : "unordered";
    out(`  changed in 30 days: ${times.length} on the first page, ${order}`);
    const trashed = changed.issues.nodes.filter((i: { trashed: unknown }) => i.trashed === true);
    const archived = changed.issues.nodes.filter((i: { archivedAt: unknown }) => i.archivedAt);
    out(`  of those, in the trash: ${trashed.length}; archived: ${archived.length}`);
  }
  // The daily check's query: issues by id, archived ones too.
  const nodes: { id: string; labels?: { nodes: { name: string }[] } }[] =
    changed?.issues.nodes ?? [];
  if (nodes.length > 0) {
    const ids = nodes.slice(0, 5).map((i) => i.id);
    const byId = await ask("Issues", {
      filter: { id: { in: ids } },
      first: 50,
      after: null,
      includeArchived: true,
    });
    if (byId) out(`  asked ${ids.length} by id, ${byId.issues.nodes.length} returned`);
  }
  // The entry rule's label filter, with a label one of those issues carries.
  const label = nodes.flatMap((i) => i.labels?.nodes ?? [])[0]?.name;
  if (label) {
    const labelled = await ask("Issues", {
      filter: {
        team: { id: { eq: chosen.id } },
        labels: { some: { name: { eqIgnoreCase: label.toUpperCase() } } },
      },
      first: 25,
      after: null,
      includeArchived: false,
    });
    if (labelled) out(`  labelled ${label} (asked in capitals): ${labelled.issues.nodes.length}`);
  }
  // Slice 2's comments query: the team's comments changed in 30 days.
  const comments = await ask("Comments", {
    filter: { updatedAt: { gt: since }, issue: { team: { id: { eq: chosen.id } } } },
    first: 50,
    after: null,
  });
  if (comments)
    out(`  comments changed in 30 days: ${comments.comments.nodes.length} on the first page`);
  await ask("Issues", {
    filter: {
      team: { id: { eq: chosen.id } },
      state: { type: { nin: ["completed", "canceled", "duplicate"] } },
      assignee: { isMe: { eq: true } },
    },
    first: 25,
    after: null,
    includeArchived: false,
  });
  return ok;
}

if (import.meta.main) {
  const key = process.env.LINEAR_CHECK_KEY?.trim();
  if (!key) {
    console.error("Set LINEAR_CHECK_KEY to a Linear personal API key; it is sent only to Linear.");
    process.exit(2);
  }
  const ok = await runCheck({ key, fetch: (url, init) => fetch(url, init), team: process.argv[2] });
  process.exit(ok ? 0 : 1);
}
