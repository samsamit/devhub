// The recruiter's verbs: its session for the person's UI, starting it (the
// person's), its scope (asked by its own session on every tool call) and the
// hiring guide it always has loaded (the person edits it).

import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { GUIDE_KEY, guideOf, MAX_GUIDE } from "../guide.ts";
import { ensureRecruiter, isRecruiter, liveRecruiter, renewRecruiter } from "../recruiter.ts";
import { createHiringStore } from "../store.ts";

const USERS = "Only the user may call it, not an agent.";

export const recruiter = defineVerb({
  name: "hiring.recruiter",
  risk: "read",
  agents: false,
  description: `The recruiter's session (dev-hub's hiring agent), or null when it isn't there. ${USERS}`,
  input: z.object({}),
  output: z.object({
    sessionId: z.string().nullable().describe("Its session; null: not started, or deleted."),
  }),
  run: async (_input, ctx) => ({ sessionId: await liveRecruiter(ctx) }),
});

export const startRecruiter = defineVerb({
  name: "hiring.startRecruiter",
  risk: "write",
  // Starting a profile session is the person's call (sessions.startWithProfile).
  agents: false,
  description:
    "Starts the recruiter when it isn't there: one session in dev-hub's own recruiter " +
    "folder with no file or shell tools, its tools kept to hiring's verbs and reading the " +
    "libraries. Briefs that waited reach it at once. Does nothing when it runs already. " +
    USERS,
  input: z.object({}),
  output: z.object({
    sessionId: z.string().describe("The recruiter's session."),
    started: z.boolean().describe("False when it was there already."),
  }),
  run: async (_input, ctx) => ensureRecruiter(ctx),
});

export const recruiterScope = defineVerb({
  name: "hiring.recruiterScope",
  // Like lead.visible: the recruiter's tools call it as their scope verb, no one else's.
  scope: "beyond",
  risk: "read",
  description:
    "The projects the recruiter's tools may reach: those with an open brief or a waiting " +
    "candidate. Asked by the calling session; empty for any session but the recruiter's.",
  input: z.object({}),
  output: z.object({ projectIds: z.array(z.string()).describe("The projects it may reach.") }),
  run: async (_input, ctx) => ({
    projectIds: isRecruiter(ctx) ? createHiringStore(ctx.db).activeProjects() : [],
  }),
});

const Guide = {
  text: z.string().describe("The hiring guide, markdown."),
  custom: z.boolean().describe("True: the person's edit; false: dev-hub's default."),
};

export const guide = defineVerb({
  name: "hiring.guide",
  scope: "free",
  risk: "read",
  description:
    "The hiring guide: the person's rules for every candidate (least-privilege tools, " +
    "frontmatter, model and effort, where a hire goes, checking for overlap and past " +
    "declines). The recruiter has it loaded; anyone proposing an agent should follow it.",
  input: z.object({}),
  output: z.object(Guide),
  run: async (_input, ctx) => guideOf(createHiringStore(ctx.db)),
});

export const setGuide = defineVerb({
  name: "hiring.setGuide",
  risk: "write",
  agents: false,
  description:
    "The person's edit of the hiring guide; empty text puts dev-hub's default back. The " +
    `recruiter gets it before its next turn. ${USERS}`,
  input: z.object({ text: z.string().max(MAX_GUIDE).describe("The guide; empty: the default.") }),
  output: z.object(Guide),
  run: async ({ text }, ctx) => {
    const store = createHiringStore(ctx.db);
    store.setState(GUIDE_KEY, text.trim() === "" ? null : text);
    try {
      await renewRecruiter(ctx);
    } catch (error) {
      throw new VerbFailure(
        `the guide is saved, but the recruiter couldn't be renewed: ${String(error)}`,
      );
    }
    const now = guideOf(store);
    ctx.emit({ type: "hiring.guideChanged", ...now });
    return now;
  },
});
