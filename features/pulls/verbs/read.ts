// pulls' first verbs (pr-state.md 7): all read, open to agents. Nothing here writes to GitHub.

import { defineVerb, type Clock } from "@dev-hub/core";
import { z } from "zod";
import { PrSchema, ReviewSchema, StatusSchema } from "../contract.ts";
import { line, type PrView } from "../match.ts";
import type { Poller } from "../poller.ts";

/** How many of a project's latest merged PRs an agent gets back; the rest are counted. */
const AGENT_MERGED = 30;

const projectId = z.string().describe("The project's id (projects.list).");

export function pullsVerbs(poller: Poller, clock: Clock) {
  const shown = (prs: PrView[]) => prs.map((pr) => ({ ...pr, line: line(pr, clock.now()) }));

  const forProject = defineVerb({
    name: "pulls.forProject",
    risk: "read",
    scope: { project: "projectId" },
    description:
      "A project's GitHub status and its pull requests: the repo its folder pushes to, the gh " +
      "account, the state (signed in, rate limited, …) with what to tell the person, when " +
      "GitHub was last read and the budget left; then the repo's PRs as dev-hub shows them, " +
      "open first (ready before draft), then merged, then closed, newest first in each, at " +
      "most 50; `counts` of the open ones over the whole repo; and which of the project's " +
      "tickets and sessions show which PRs. Reads " +
      "dev-hub's copy; it asks GitHub nothing.",
    input: z.object({
      projectId,
      open: z
        .boolean()
        .optional()
        .describe("Only open and draft PRs (default true); false lists all."),
    }),
    output: z.object({
      status: StatusSchema.describe("The project's GitHub status."),
      prs: z.array(PrSchema).describe("The PRs, in shown order."),
      counts: z
        .object({
          open: z.number().int().describe("Open PRs, drafts included."),
          draft: z.number().int().describe("Of those, drafts."),
          failing: z.number().int().describe("Of those whose checks are read, how many fail."),
          checksUnread: z
            .number()
            .int()
            .describe(
              "Open PRs whose checks aren't read (only PRs a ticket or session shows, or the " +
                "person must act on, are), so whether they fail isn't known.",
            ),
        })
        .describe("The repo's open PRs counted, all of them, past the 50 listed too."),
      matches: z
        .array(
          z.object({
            on: z.enum(["ticket", "session"]).describe("What shows the PRs."),
            id: z.string().describe("The ticket's or session's id."),
            prs: z.array(z.number().int()).describe("The PR numbers it shows, in shown order."),
            review: ReviewSchema.optional(),
          }),
        )
        .describe("The project's tickets and sessions that show PRs; one with none isn't listed."),
      matched: z.array(PrSchema).describe("Every PR `matches` names, whatever its state."),
    }),
    run: async ({ projectId, open }) => {
      const { matches, prs } = poller.matchesOf(projectId);
      return {
        status: poller.status(projectId),
        prs: shown(poller.forProject(projectId, open ?? true)),
        counts: poller.counts(projectId),
        matches,
        matched: shown(prs),
      };
    },
  });

  const merged = defineVerb({
    name: "pulls.merged",
    risk: "read",
    scope: { lists: "projects" },
    description:
      "The pull requests merged in a time range, per project, by the time GitHub says they " +
      "merged, from dev-hub's copy of every PR in the repo (pulls.forProject lists at most 50). " +
      "Feeds the dashboard. `repo` null: the project has no GitHub repo to read, so an empty " +
      "list isn't 'none merged'. `indexed` false: the first read of the repo isn't done, so PRs " +
      "may be missing. `current` false: the repo isn't polled now (no open ticket or recent " +
      "session) or can't be read, so merges after `readTo` may be missing. It asks GitHub " +
      `nothing. Agents get back each project's count and its latest ${AGENT_MERGED} PRs.`,
    input: z.object({
      from: z.iso.datetime({ offset: true }).describe("Start of the range (ISO 8601), included."),
      to: z.iso.datetime({ offset: true }).describe("End of the range (ISO 8601), left out."),
      projectIds: z.array(z.string()).describe("The projects (ids from projects.list)."),
    }),
    output: z.object({
      projects: z
        .array(
          z.object({
            id: z.string().describe("The project's id."),
            repo: z.string().nullable().describe("Its GitHub repo, owner/name, or null."),
            indexed: z.boolean().describe("The first read of every PR in the repo is done."),
            current: z.boolean().describe("The repo is polled now and was read."),
            readTo: z
              .string()
              .nullable()
              .describe(
                "Up to when the copy is known to hold the repo's changes (ISO 8601): the last " +
                  "read, or the newest change seen before dev-hub last started; null before any.",
              ),
            prs: z
              .array(
                z.object({
                  number: z.number().int(),
                  title: z.string(),
                  url: z.string(),
                  mergedAt: z.string().describe("When it merged (ISO 8601)."),
                }),
              )
              .describe("The PRs merged in the range, oldest first."),
          }),
        )
        .describe("One row per project asked for; one pulls doesn't know (yet) is left out."),
    }),
    agentReply: (output) => ({
      projects: output.projects.map(({ prs, ...rest }) => ({
        ...rest,
        count: prs.length,
        latest: prs.slice(-AGENT_MERGED),
      })),
    }),
    run: async ({ from, to, projectIds }) => ({
      projects: projectIds.flatMap((id) => {
        const row = poller.merged(id, from, to);
        return row ? [{ id, ...row }] : [];
      }),
    }),
  });

  const forTicket = defineVerb({
    name: "pulls.forTicket",
    risk: "read",
    scope: { project: "projectId" },
    description:
      "The pull requests of one ticket: those whose head branch or title names the ticket's " +
      "key, any case, not touching a letter or digit (eng-12-fix, feature/ENG-12-…, " +
      "'ENG-12 Fix …' match ENG-12; eng-121 doesn't), and those made into the ticket with " +
      "pulls.makeTicket. Closed tickets match too. Ordered " +
      "open (ready before draft), merged, closed, newest first in each; each with its state, " +
      "checks with counts, review and link. Needs the tickets feature. Reads dev-hub's copy.",
    input: z.object({
      projectId,
      ticket: z.string().describe("The ticket's id or key (ENG-12, T-12)."),
    }),
    output: z.object({
      ticket: z.object({ id: z.string(), key: z.string() }).describe("The ticket found."),
      prs: z.array(PrSchema).describe("Its PRs, in shown order; empty when none matches."),
    }),
    run: async ({ projectId, ticket }) => {
      const found = poller.ticket(projectId, ticket);
      return { ticket: { id: found.id, key: found.key }, prs: shown(found.prs) };
    },
  });

  const forSession = defineVerb({
    name: "pulls.forSession",
    risk: "read",
    scope: { session: "sessionId" },
    description:
      "A session's git branch (the latest Claude Code's transcript records) and the pull " +
      "requests opened from it: head branch equal to the session's branch, from the same " +
      "repo (not a fork). A session on the repo's default branch has none. A session " +
      "pulls.startSession started shows its PR alone, with `review`. Ordered as " +
      "pulls.forTicket. Reads dev-hub's copy.",
    input: z.object({ sessionId: z.string().describe("dev-hub's id for the session.") }),
    output: z.object({
      branch: z.string().nullable().describe("The session's branch, or null when unknown."),
      prs: z.array(PrSchema).describe("Its PRs, in shown order; empty when none matches."),
      review: ReviewSchema,
    }),
    run: async ({ sessionId }) => {
      const found = poller.session(sessionId);
      return { branch: found.branch, prs: shown(found.prs), review: found.review };
    },
  });

  const refresh = defineVerb({
    name: "pulls.refresh",
    risk: "read",
    scope: { project: "projectId" },
    description:
      "Check now: reads the project's git remote again, then asks GitHub at once for the " +
      "repo's PRs changed lately and the checks and review of matched ones (read-only queries, " +
      "usually one, 1 to 3 points of the person's GitHub budget). Changes only dev-hub's copy. At " +
      "most once every 10 s per repo: a call sooner is refused with when the next may run. " +
      "Waits while GitHub's limit is used up. Gives the project's status afterwards.",
    input: z.object({ projectId }),
    output: z.object({
      status: StatusSchema.describe("The project's GitHub status after the check."),
    }),
    run: async ({ projectId }) => ({ status: await poller.refresh(projectId) }),
  });

  return [forProject, merged, forTicket, forSession, refresh];
}
