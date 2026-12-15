import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import type { HostOf } from "../host.ts";
import { ProviderAccountState } from "../providers.ts";

export const account = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.account",
    scope: "free",
    risk: "read",
    description:
      "The Claude account a session's next turn runs on (its provider's, or with auto-switch " +
      "the one it would move to; without sessionId, the provider a new session would start on: " +
      "the default's, or with auto-switch the first with room; with default, the default's " +
      "whatever auto-switch would do): the provider's id, name, config folder and " +
      "whether it is the default, who `claude` is signed in as there (email, organization, " +
      "plan, API key source, provider) and its latest five-hour and seven-day usage. When " +
      "apiKeySource is set, usage is billed to that API key, not the subscription. When " +
      "signedIn is false, the user signs in in a terminal; dev-hub never handles login. Read " +
      "once, then kept current by live sessions; reads only.",
    input: z.object({
      refresh: z
        .boolean()
        .optional()
        .describe("Ask `claude` again instead of answering from what dev-hub last read."),
      sessionId: z.string().min(1).optional().describe("The session whose provider to read."),
      default: z
        .boolean()
        .optional()
        .describe("Without sessionId: read the default provider, even when auto-switch would not."),
    }),
    output: ProviderAccountState,
    run: async ({ refresh, sessionId, default: byDefault }, ctx) =>
      await hostOf(ctx).account(refresh ?? false, sessionId, byDefault ?? false),
  });
