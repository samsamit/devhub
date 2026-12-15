// pulls.startSession (docs/specs/pr-session.md 3): a session on a PR, with the PR in its first
// message and its code in a checkout beside the project folder it runs in. It reads GitHub and
// writes nothing there. Each call it makes is the caller's own: an agent's stays an agent's.

import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { PROPOSING_VERBS } from "../proposal-contract.ts";
import { firstPrompt, sessionBrief as briefText, titleOf, type Place } from "../block.ts";
import type { PrDetail, PrFiles } from "../detail-types.ts";
import type { FetchHead } from "../fetch.ts";
import { CODE_FAILED } from "../match.ts";
import type { Poller } from "../poller.ts";

/** Other features' verbs, each absent while its feature is off. */
const CHECKOUT = "workspaces.checkout";
const HOLD = "workspaces.holdCheckout";
const LINK = "tickets.link";

const Session = z.object({
  id: z.string().describe("The session's id."),
  title: z.string().describe("Its title."),
  status: z.string().describe("Its status (starting at first)."),
});

const projectId = z.string().describe("The project's id (projects.list).");
const number = z
  .number()
  .int()
  .min(1)
  .max(2 ** 31 - 1)
  .describe("The PR's number in the project's repo (2731 for #2731).");
const commit = z.string().regex(/^[0-9a-f]{40}$/);

type Reads = {
  detail: (input: { projectId: string; number: number }) => Promise<PrDetail>;
  files: (input: { projectId: string; number: number }) => Promise<PrFiles>;
};

export function sessionVerbs(poller: Poller, reads: Reads, fetchHead: FetchHead) {
  async function call<T>(ctx: VerbContext, name: string, input: unknown): Promise<T> {
    if (!ctx.call) throw new VerbFailure("sessions can't be started from here");
    return (await ctx.call(name, input)) as T;
  }

  /** The PR's head commit on disk: fetched when the repo lacks it, then checked out. */
  async function checkOut(ctx: VerbContext, project: string, { pr }: PrDetail) {
    try {
      await fetchHead({
        folder: poller.folderOf(project),
        repo: pr.repo,
        number: pr.number,
        commit: pr.headOid,
      });
      const { checkout } = await call<{ checkout: { id: string; path: string } }>(ctx, CHECKOUT, {
        projectId: project,
        name: `pr-${pr.number}`,
        label: titleOf(pr),
        commit: pr.headOid,
      });
      return checkout;
    } catch (error) {
      throw new VerbFailure(`${CODE_FAILED}: ${(error as Error).message}`);
    }
  }

  const startSession = defineVerb({
    name: "pulls.startSession",
    risk: "write",
    scope: { project: "projectId" },
    description:
      "Starts a session on a pull request, for reviewing it: a new session in the project's " +
      "folder whose first message opens with the PR (title, author, state, base and head with " +
      "its commit, reviewers, checks with a failing one's step, description, open review " +
      "threads, changed files; bounded, other people's text marked as data), then the person's " +
      "message. Its head commit is put in a folder of its own beside (workspaces.checkout), " +
      "fetched from GitHub when the repo lacks it; with workspaces off, or checkout false, the " +
      "session reads the code through pulls.fileAt. When the code can't be had nothing starts. " +
      "The session shows on the PR (pulls.forProject's matches, with `review`), is named " +
      "`PR #12 · <title>`, and is linked to the ticket that shows the PR when exactly one does. " +
      "Look there first: a session already on the PR may be the one to go on with. It writes " +
      "nothing to GitHub: a session the person starts proposes what to write (pulls.propose, " +
      "bound to the PR) for the person to approve; one an agent starts drafts in chat, or " +
      "proposes through its own pulls write switch. An agent needs " +
      "only pulls' write switch: the session and the checkout are made on this verb's account. " +
      "Returns the session at once (status starting).",
    input: z.object({
      projectId,
      number,
      prompt: z
        .string()
        .optional()
        .describe("The person's message after the PR; omit for 'Review this PR.'"),
      checkout: z
        .boolean()
        .default(true)
        .describe("Put the PR's code on disk for the session (default); false leaves it out."),
      model: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe("A model value from sessions.commands; omit or null for the user's default."),
      effort: z
        .enum(["low", "medium", "high", "xhigh", "max"])
        .nullable()
        .optional()
        .describe("Reasoning effort; omit or null for the model's default."),
      permissionMode: z
        .enum(["default", "plan"])
        .optional()
        .describe("default (asks before edits and commands) or plan (only reads and plans)."),
    }),
    output: z.object({
      session: Session.describe("The new session, as sessions.start returns it."),
      checkout: z
        .object({
          path: z.string().describe("The folder with the PR's code."),
          commit: z.string().describe("The commit it is at: the PR's head when it started."),
        })
        .nullable()
        .describe("Where the PR's code is, or null when the session has none on disk."),
      ticket: z
        .object({ id: z.string(), key: z.string() })
        .nullable()
        .describe("The ticket the session was linked to, or null."),
    }),
    run: async (input, ctx) => {
      const project = input.projectId;
      const pull = { projectId: project, number: input.number };
      const [detail, files] = await Promise.all([reads.detail(pull), reads.files(pull)]);
      const { pr } = detail;
      const checkout =
        input.checkout && ctx.verb?.(CHECKOUT) ? await checkOut(ctx, project, detail) : null;
      const place: Place = checkout && { path: checkout.path, commit: pr.headOid };
      // One ticket shows it, or none is guessed.
      const showing = poller.ticketsShowing(project, pr.number);
      const ticket = showing.length === 1 && ctx.verb?.(LINK) ? showing[0]! : null;

      const { session } = await call<{ session: z.infer<typeof Session> }>(ctx, "sessions.start", {
        projectId: project,
        prompt: firstPrompt({
          projectId: project,
          detail,
          files,
          place,
          ticket,
          message: input.prompt,
          proposes: ctx.caller !== "agent",
        }),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.effort !== undefined ? { effort: input.effort } : {}),
        ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
        // What compaction keeps, and proposing on its own PR (pr-proposals.md 1.11): sessions
        // takes a brief and bound verbs from the person only.
        ...(ctx.caller === "agent"
          ? {}
          : {
              briefs: [{ verb: sessionBrief.name, bind: { ...pull, repo: pr.repo, ...place } }],
              boundVerbs: PROPOSING_VERBS.map((verb) => ({ verb, bind: pull })),
            }),
      });
      poller.startedOn(session.id, pr.repo, pr.number, pr.headOid);

      // The session works without any of these.
      const tried = async <T>(work: () => Promise<T>) => {
        try {
          return await work();
        } catch {
          return null;
        }
      };
      if (checkout) {
        await tried(() =>
          call(ctx, HOLD, { projectId: project, checkoutId: checkout.id, sessionId: session.id }),
        );
      }
      const linked =
        ticket &&
        (await tried(() =>
          call<object>(ctx, LINK, {
            projectId: project,
            sessionId: session.id,
            ticketId: ticket.id,
          }),
        ));
      const renamed = await tried(() =>
        call<{ session: z.infer<typeof Session> }>(ctx, "sessions.rename", {
          id: session.id,
          title: `PR ${titleOf(pr).replace(" ", " · ")}`,
        }),
      );
      return {
        session: renamed?.session ?? session,
        checkout: place,
        ticket: linked ? ticket : null,
      };
    },
  });

  const sessionBrief = defineVerb({
    name: "pulls.sessionBrief",
    risk: "read",
    scope: { project: "projectId" },
    // Sessions calls it to build a session's system prompt; an agent has the text already.
    agents: false,
    description:
      "The pull request part of a session's brief (sessions.start's briefs), for a session " +
      "pulls.startSession started: which PR it is on, where its code is and how to treat it. " +
      "Sessions calls it at every launch and resume.",
    input: z.object({
      projectId,
      number,
      // As it was read: the project may push elsewhere later.
      repo: z.string().describe("The PR's repo on GitHub (owner/name)."),
      path: z.string().optional().describe("The folder with the PR's code, when it has one."),
      commit: commit.optional().describe("The commit that folder is at."),
      sessionId: z.string().optional().describe("The session whose brief is built."),
    }),
    output: z.object({ brief: z.string().nullable().describe("The PR's part of the brief.") }),
    run: async ({ repo, number, path, commit }) => ({
      brief: briefText(repo, number, path && commit ? { path, commit } : null),
    }),
  });

  return [startSession, sessionBrief];
}
