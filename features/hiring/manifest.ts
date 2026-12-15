// Hiring (T-7, docs/specs/hiring.md): an agent proposes an agent as a
// candidate, an inert row no session loads, and the person hires it into
// dev-hub's library or the project's personal library, never a .claude folder.
// T-49 and T-54 (docs/specs/hiring-discuss.md): the person talks a candidate
// through with the recruiter, dev-hub's hiring agent, in its chat; it drafts
// candidates from briefs (hiring.request) under the person's hiring guide.

import { defineFeature } from "@dev-hub/core";
import { migrations } from "./store.ts";
import { defaultRecruiterDir, ensureRecruiter, RECRUITER_AGENT } from "./recruiter.ts";
import { decline } from "./verbs/decline.ts";
import { candidateContext } from "./context.ts";
import { changes, message, revisions, thread } from "./verbs/revisions.ts";
import { hire } from "./verbs/hire.ts";
import { get, list } from "./verbs/list.ts";
import { propose, update } from "./verbs/propose.ts";
import { guide, recruiter, recruiterScope, setGuide, startRecruiter } from "./verbs/recruiter.ts";
import { request, requests } from "./verbs/request.ts";

export function createHiringFeature(options: { dir?: () => string } = {}) {
  const dir = options.dir ?? defaultRecruiterDir;
  return defineFeature({
    name: "hiring",
    description:
      "Hiring: agents are proposed for the person to hire; no agent writes a library agent " +
      "itself. To grow the team, ask dev-hub's recruiter with hiring.request (the need, " +
      "context, constraints and a suggested destination): it checks the libraries and past " +
      "declines, follows the person's hiring guide (hiring.guide) and proposes a candidate, " +
      "and may ask you about the need (hiring.message; answer the same way). hiring.propose " +
      "stores a candidate directly (the whole agent file, a reason and a suggested " +
      "destination); the person reviews it: they hire it into dev-hub's library (every " +
      "project's sessions; the default) or the project's personal library (that project's " +
      "only), may edit it or drop fields first, talk it through with the recruiter in its " +
      "chat, or decline it with a reason that comes back to you as a message. " +
      "Fields beyond name, description, model, effort, systemPrompt and color widen what " +
      "agents may do and are the person's to grant; propose only what the agent needs. To " +
      "change a hired agent, propose it again under its name: the person sees a diff. Revise " +
      "a waiting candidate with hiring.update, with a note on what changed and why; follow " +
      "them with hiring.list, hiring.get, hiring.revisions and hiring.changes. A room's lead that needs a role " +
      "no hired agent fits asks with hiring.request, hears when the person hires it, and " +
      "then adds it to its room (rooms.addMember). Agents only, no skills.",
    summary: "Agents propose agents; you talk them through with the recruiter and hire them.",
    requires: ["projects", "sessions", "harness", "library"],
    verbs: [
      propose,
      update,
      list,
      get,
      hire,
      decline,
      request,
      requests,
      message,
      thread,
      changes,
      revisions,
      guide,
      setGuide,
      recruiter,
      startRecruiter,
      recruiterScope,
    ],
    migrations,
    // A candidate (or all of them) the person pins to a chat, the recruiter's above all.
    context: [candidateContext],
    // dev-hub's own recruiter runs while hiring does: started here, never by an agent's call.
    start: async (ctx) => {
      try {
        await ensureRecruiter(ctx, { folder: dir, renew: true });
      } catch (error) {
        console.error("dev-hub: hiring couldn't start the recruiter", error);
      }
    },
    agents: async () => [RECRUITER_AGENT],
  });
}

export default createHiringFeature();
