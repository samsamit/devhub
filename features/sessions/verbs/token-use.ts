import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import type { HostOf } from "../host.ts";
import { TokenUse } from "../token-use.ts";

export const tokenUse = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.tokenUse",
    scope: { session: "id" },
    risk: "read",
    description:
      "A session's tokens and estimated cost so far, by kind (input, output, cache reads, " +
      "cache writes), with its compaction and subagents; its context at the first API call " +
      "(its starting size); and the calls that wrote its context to the cache again after " +
      "the cache expired while it was idle. Costs are Claude Code's estimates at list price: " +
      "on a subscription they show proportions, not a bill. A group of sessions costs their " +
      "sum; a subagent run inside a session counts in that session's. Reads only.",
    input: z.object({ id: z.string().min(1).describe("The session's id.") }),
    output: z.object({ use: TokenUse.describe("Its token use so far.") }),
    run: async ({ id }, ctx) => ({ use: hostOf(ctx).tokenUse(id) }),
  });
