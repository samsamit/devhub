import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";
import { busyFor, ifIdle, includeWaiting, refused } from "./stop.ts";

const Id = z.string().min(1).describe("The top-level session's id (from sessions.list).");

export const archive = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.archive",
    scope: { session: "id" },
    risk: "write",
    description:
      "Archives a top-level session: it leaves the sidebar and sessions.list {archived: false}, and is never " +
      "deleted; sessions.search still finds it and sessions.list {archived: true} lists it. " +
      "It does not stop a live session (sessions.stop does). A new message to it, or " +
      "sessions.unarchive, brings it back. Emits sessions.upserted.",
    input: z.object({ id: Id, ifIdle, includeWaiting }),
    output: z.object({
      session: SessionSummary.describe("The session, now archived."),
      refused,
    }),
    run: async ({ id, ifIdle, includeWaiting }, ctx) => {
      const host = hostOf(ctx);
      const why = busyFor(host, id, { ifIdle, includeWaiting });
      if (why) return { session: host.find(id)!, refused: why };
      return { session: host.archive(id) };
    },
  });

export const unarchive = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.unarchive",
    scope: { session: "id" },
    risk: "write",
    description:
      "Brings an archived session back into the sidebar and sessions.list {archived: false}. Emits " +
      "sessions.upserted.",
    input: z.object({ id: Id }),
    output: z.object({ session: SessionSummary.describe("The session, no longer archived.") }),
    run: async ({ id }, ctx) => ({ session: hostOf(ctx).unarchive(id) }),
  });
