// What needs the person, and PRs no ticket shows (docs/specs/pr-attention.md 3, 4). Reads
// dev-hub's copy; pulls.makeTicket makes a local dev-hub ticket and never writes to GitHub.

import { defineVerb, VerbFailure, type Clock } from "@dev-hub/core";
import { z } from "zod";
import { PrSchema } from "../contract.ts";
import { line, type PrView } from "../match.ts";
import type { Poller } from "../poller.ts";

const projectId = z.string().describe("The project's id (projects.list).");

export function attentionVerbs(poller: Poller, clock: Clock) {
  const shown = <T extends PrView>(pr: T) => ({ ...pr, line: line(pr, clock.now()) });

  const needsYou = defineVerb({
    name: "pulls.needsYou",
    risk: "read",
    scope: { lists: "projects" },
    description:
      "The pull requests that need the person (gh's account) now, across the projects not " +
      "hidden: a review asked of them or a team they're in, and their own PRs with changes " +
      "requested, checks failing, or approved and passing (ready to merge); each PR's " +
      "`attention` says which. Per project (oldest first), most urgent first, newest first " +
      "within that; each with the project's ticket that shows it (its key), or null for a PR " +
      "no ticket shows. A repo two projects share lists a PR once, under the first project " +
      "whose ticket shows it, else the oldest; a caller kept to some projects sees only " +
      "theirs, so it may miss one listed under another. Only repos pulls polls " +
      "(open tickets or recent sessions) are read. Reads dev-hub's copy; it asks GitHub nothing. " +
      "The event pulls.needsYou carries the same list whenever it changes.",
    input: z.object({}),
    output: z.object({
      projects: z
        .array(
          z.object({
            id: z.string().describe("The project's id."),
            name: z.string().describe("The project's name."),
            prs: z
              .array(
                PrSchema.extend({
                  ticket: z
                    .object({ id: z.string(), key: z.string() })
                    .nullable()
                    .describe("The project's ticket showing the PR, or null when none does."),
                }),
              )
              .describe("Its PRs that need the person, most urgent first."),
          }),
        )
        .describe("The projects with a PR that needs the person; none when nothing does."),
    }),
    run: async () => ({
      projects: poller.needsYou().map((p) => ({ ...p, prs: p.prs.map(shown) })),
    }),
  });

  const unmatched = defineVerb({
    name: "pulls.unmatched",
    risk: "read",
    scope: { project: "projectId" },
    description:
      "A project's open pull requests (drafts too) that none of its tickets shows: neither " +
      "the key in the head branch or title nor made into a ticket with pulls.makeTicket. " +
      "Newest first, at most 100, each with who must act (`attention`). Reads dev-hub's copy.",
    input: z.object({ projectId }),
    output: z.object({
      prs: z.array(PrSchema).describe("The PRs, newest first."),
      tickets: z
        .boolean()
        .describe("The tickets feature runs, so pulls.makeTicket can make a ticket of one."),
    }),
    run: async ({ projectId }) => {
      const out = poller.unmatched(projectId);
      return { prs: out.prs.map(shown), tickets: out.tickets };
    },
  });

  const makeTicket = defineVerb({
    name: "pulls.makeTicket",
    risk: "write",
    scope: { project: "projectId" },
    description:
      "Makes a local dev-hub ticket for a pull request no ticket of the project shows, titled " +
      "as the PR, and links the PR to it, so it shows there as a matched PR does (its fields, " +
      "chip and Pull request tab). Goes through tickets.create with the caller's own rights; " +
      "it creates no issue in Linear or any other source and writes nothing to GitHub. " +
      "Refused when a ticket of the project already shows the PR, or tickets isn't running. " +
      "Returns the new ticket's id and key.",
    input: z.object({
      projectId,
      number: z.number().int().positive().describe("The PR's number in the project's repo."),
    }),
    output: z.object({
      ticket: z
        .object({ id: z.string(), key: z.string() })
        .describe("The ticket made (T-12 style key)."),
    }),
    run: async ({ projectId, number }, ctx) => ({
      ticket: await poller.makeTicket(projectId, number, (input) => {
        if (!ctx.call) throw new VerbFailure("tickets can't be called from here");
        return ctx.call("tickets.create", input);
      }),
    }),
  });

  return [needsYou, unmatched, makeTicket];
}
