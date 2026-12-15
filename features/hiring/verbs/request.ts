// Briefs (docs/specs/hiring-discuss.md 2.2): a lead, a room lead or a session
// asks the recruiter for an agent instead of writing the file itself. A brief
// is a row and a message to the recruiter that already runs: an agent's call
// never starts the recruiter.

import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Destination, Request, RequestStatus } from "../contract.ts";
import { call, emit } from "../hiring.ts";
import { briefText, liveRecruiter, send } from "../recruiter.ts";
import { createHiringStore } from "../store.ts";

const optionalText = (what: string) => z.string().trim().min(1).max(4000).optional().describe(what);

export const request = defineVerb({
  name: "hiring.request",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Asks dev-hub's recruiter for an agent: the default way to grow the team, instead of " +
    "writing the agent file yourself. Give the need, what the recruiter should know, the " +
    "limits it must keep, and where you suggest it goes. The recruiter checks the libraries " +
    "for overlap and past declines, then proposes a candidate (hiring.propose) the person " +
    "reviews; you hear when it does, and it may ask you about the need (hiring.message). " +
    "Returns the brief and whether it reached the recruiter (if not, it waits for the " +
    "recruiter's next start).",
  input: z.object({
    projectId: z.string().min(1).describe("The project the agent is wanted for."),
    need: z
      .string()
      .trim()
      .min(1)
      .max(4000)
      .describe("What the agent is needed for: the job, and what the team lacks."),
    context: optionalText("What the recruiter should know: the project, the room, the work."),
    constraints: optionalText("Limits it must keep, e.g. read-only, no Bash, a model."),
    to: Destination.optional().describe("Where you suggest it goes; the person decides."),
  }),
  output: z.object({
    request: Request.describe("The brief."),
    delivered: z.boolean().describe("Whether it reached the recruiter's session."),
  }),
  run: async ({ projectId, need, context, constraints, to }, ctx) => {
    // Who asked, for the recruiter to read: an agent's brief never passes for the person's.
    let title = ctx.caller === "agent" ? "an agent outside dev-hub's sessions" : "the person";
    if (ctx.session) {
      const { sessions } = await call<{ sessions: { id: string; title: string }[] }>(
        ctx,
        "sessions.list",
        {},
      ).catch(() => ({ sessions: [] }));
      title = sessions.find((s) => s.id === ctx.session)?.title?.trim() || "a session";
    }
    const store = createHiringStore(ctx.db);
    const brief = store.addRequest({
      projectId,
      requesterSession: ctx.session ?? null,
      requesterTitle: title,
      need,
      context: context ?? null,
      constraints: constraints ?? null,
      to: to ?? null,
    });
    emit(ctx, { type: "hiring.requestUpserted", request: brief });
    const recruiter = await liveRecruiter(ctx);
    const delivered = recruiter ? await send(ctx, recruiter, briefText(brief)) : false;
    return { request: brief, delivered };
  },
});

export const requests = defineVerb({
  name: "hiring.requests",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "Briefs for the recruiter (hiring.request), newest first: open (no candidate yet), " +
    "proposed (with its candidate) or closed. Reads only.",
  input: z.object({
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe("Only this project's; left out, every project's (a session must name one)."),
    status: RequestStatus.optional().describe("Only briefs in this status."),
  }),
  output: z.object({ requests: z.array(Request).describe("Newest first.") }),
  run: async ({ projectId, status }, ctx) => ({
    requests: createHiringStore(ctx.db).requests({ projectId, status }),
  }),
});
