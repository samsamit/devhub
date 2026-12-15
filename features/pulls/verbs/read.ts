// pulls' four verbs (pr-state.md 7): all read, open to agents. Nothing here writes to GitHub.

import { defineVerb, type Clock } from "@dev-hub/core";
import { z } from "zod";
import { PrSchema, ReviewSchema, StatusSchema } from "../contract.ts";
import { line, type PrView } from "../match.ts";
import type { Poller } from "../poller.ts";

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
      "most 50; and which of the project's tickets and sessions show which PRs. Reads " +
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
        matches,
        matched: shown(prs),
      };
    },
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

  return [forProject, forTicket, forSession, refresh];
}
