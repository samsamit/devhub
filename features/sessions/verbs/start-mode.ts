import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { PermissionMode, SessionSummary, StartMode } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const startMode = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.startMode",
    risk: "read",
    scope: "free",
    description:
      "The permission mode new sessions start in when none is asked for (sessions.start " +
      "without permissionMode, from the user or an agent, and rooms' members): default, plan " +
      "or auto, the user's setting. Also Claude Code's own permissions.defaultMode from the " +
      "default provider's settings, which dev-hub shows but never applies.",
    input: z.object({}),
    output: z.object({
      mode: StartMode,
      claudeDefault: PermissionMode.nullable().describe(
        "permissions.defaultMode in Claude Code's own settings (default provider), or null.",
      ),
    }),
    run: async (_input, ctx) => hostOf(ctx).startMode(),
  });

const RANK = { plan: 0, default: 1, auto: 2 } as const;

export const setStartMode = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setStartMode",
    // Agents start sessions in this mode, so choosing it is the user's call (ADR 0002).
    risk: "approve",
    description:
      "Sets the permission mode new sessions start in when none is asked for: default, plan " +
      "or auto. Sessions agents start follow it too, and an agent may keep messaging and " +
      "stopping a session it started in auto. Sessions already started keep their mode. The " +
      "user's call only: agents never get it. Emits sessions.startMode.",
    input: z.object({ mode: StartMode }),
    output: z.object({ mode: StartMode }),
    // An agent may propose it (settings.propose, ADR 0016); auto widens what agents may do.
    proposable: {
      setting: () => "sessions.startMode",
      describe: async ({ mode }, ctx) => {
        const now = hostOf(ctx).startMode().mode;
        return {
          title: "Start mode of new sessions",
          fields: [
            {
              label: "Start mode",
              current: now,
              proposed: mode,
              // plan asks before every edit, default before risky tools, auto rarely.
              widens: RANK[mode] > RANK[now],
            },
          ],
        };
      },
    },
    run: async ({ mode }, ctx) => ({ mode: hostOf(ctx).setStartMode(mode) }),
  });

export const setPredecessor = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setPredecessor",
    // It widens which session may steer others, so it is the user's (or a feature acting
    // on the user's call, as the lead's new chat): never an agent's.
    agents: false,
    risk: "write",
    scope: { session: "id" },
    description:
      "Records that a session continues another (e.g. a new lead chat continuing the old " +
      "one): it may then message and stop, in auto mode, the sessions its predecessor (or " +
      "theirs) started, as that one could. Only the user may call it, never an agent. " +
      "Returns the session.",
    input: z.object({
      id: z.string().min(1).describe("The session that continues the other (top-level)."),
      predecessor: z.string().min(1).describe("The session it continues."),
    }),
    output: z.object({ session: SessionSummary.describe("The session that continues the other.") }),
    run: async ({ id, predecessor }, ctx) => ({
      session: hostOf(ctx).setPredecessor(id, predecessor),
    }),
  });
