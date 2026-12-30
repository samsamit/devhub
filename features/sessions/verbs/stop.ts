import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

/** What a caller that must not cut a turn off (a trigger) asks for; see `busyFor`. */
export const ifIdle = z
  .boolean()
  .optional()
  .describe(
    "true: act only if the session isn't mid-turn (running, starting, or cut off by a " +
      "restart and about to resume) right now, nor waiting for the person unless includeWaiting; otherwise do nothing and say why in `refused`.",
  );
export const includeWaiting = z
  .boolean()
  .optional()
  .describe("With ifIdle: also act on a session waiting for the person.");
/** Why `ifIdle` refuses the session now, or undefined when it may be acted on. */
export function busyFor(
  host: ReturnType<HostOf>,
  id: string,
  input: { ifIdle?: boolean; includeWaiting?: boolean },
): "mid-turn" | "waiting" | undefined {
  const s = input.ifIdle ? host.find(id) : undefined;
  if (s?.status === "running" || s?.status === "starting") return "mid-turn";
  if (s && host.willResume(id)) return "mid-turn";
  return s?.status === "waiting" && !input.includeWaiting ? "waiting" : undefined;
}
export const refused = z
  .enum(["mid-turn", "waiting"])
  .optional()
  .describe("Set when ifIdle left the session alone: why. Nothing was done.");

export const stop = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.stop",
    scope: { session: "id" },
    risk: "write",
    // Ends or settles work, so it still runs while dev-hub shuts down.
    whileClosing: true,
    description:
      "Stops a running session: ends its `claude` process, denies any unanswered permission " +
      "request or question, and marks it and its running subagents stopped. Its transcript " +
      "stays, and sessions.send resumes it later. For a subagent running inside its parent, " +
      "stops only that subagent through Claude Code (the parent goes on); a stopped subagent " +
      "continues as a fork. An agent may stop only sessions in default or plan mode, or in " +
      "auto ones its session (or a chat it continues) started, as with sessions.send: one " +
      "the user put in another looser mode, and its subagents, are the user's. Agents get " +
      "back { id, status } (and refused, when ifIdle left it alone); the UI and the CLI get " +
      "the session.",
    input: z.object({
      id: z.string().min(1).describe("The session's or subagent's id (from sessions.list)."),
      ifIdle,
      includeWaiting,
      steerKey: z
        .string()
        .optional()
        .describe("The session's steer key, held by the feature that started it (a room)."),
    }),
    output: z.object({
      session: SessionSummary.describe("The session, now stopped."),
      refused,
    }),
    agentReply: ({ session, refused }) => ({ id: session.id, status: session.status, refused }),
    run: async ({ id, steerKey, ifIdle, includeWaiting }, ctx) => {
      const host = hostOf(ctx);
      const why = busyFor(host, id, { ifIdle, includeWaiting });
      if (why) return { session: host.find(id)!, refused: why };
      if (ctx.caller === "agent") host.refuseLooseForAgent(id, { session: ctx.session, steerKey });
      return { session: await host.stop(id) };
    },
  });
