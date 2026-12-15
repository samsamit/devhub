import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const bind = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.bind",
    scope: { session: "id" },
    risk: "write",
    // It gives a session a tool that runs without asking: the user's call (rooms makes it
    // on the user's OK).
    agents: false,
    description:
      "Binds a verb into a session's dev-hub tools: the session gets it as a tool with the " +
      "`bind` fields filled in by dev-hub and left out of the tool's schema, replacing that " +
      "verb's general tool and any earlier binding of the same verb. Like every dev-hub tool " +
      "it is pre-allowed. A live session gets it from its next turn (a running turn finishes " +
      "first); a stopped one when it resumes; it stays across resumes and " +
      "sessions.setProfile. Approve and user-only verbs can't be bound. Only the user may " +
      "call it, never an agent.",
    input: z.object({
      id: z.string().min(1).describe("The top-level session's id."),
      verb: z.string().min(1).describe("The verb to bind, e.g. rooms.post."),
      bind: z
        .record(z.string(), z.unknown())
        .describe("The verb's input fields dev-hub fills in on every call."),
    }),
    output: z.object({ session: SessionSummary.describe("The session.") }),
    run: async ({ id, verb, bind: fields }, ctx) => ({
      session: await hostOf(ctx).bind(id, { verb, bind: fields }),
    }),
  });
