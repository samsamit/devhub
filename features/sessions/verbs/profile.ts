import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionProfile, SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

// A profile widens what a session's dev-hub tools reach, so setting one is the
// user's call: write verbs with `agents: false`, not approve verbs, since they
// start work rather than grant a request.

export const startWithProfile = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.startWithProfile",
    agents: false,
    risk: "write",
    description:
      "Starts a session that works only through dev-hub: no built-in tools (Read, Edit, " +
      "Write, Bash...), none of the user's own MCP servers, the profile's text appended to " +
      "the system prompt, and every read and write dev-hub verb as a tool (never an approve " +
      "verb), run as an agent and kept to the projects the profile's scope verb names. The " +
      "profile is stored and used again whenever the session resumes. For features that run " +
      "such a session. Without a prompt it waits idle with an empty chat, and Claude starts " +
      "on its first sessions.send. Only the user may call it, never an agent.",
    input: z.object({
      projectId: z.string().min(1).describe("The project whose folder it runs in."),
      prompt: z
        .string()
        .min(1)
        .optional()
        .describe("The first message to Claude; also the title. Omit to start with no turn."),
      profile: SessionProfile.describe("How the session runs."),
    }),
    output: z.object({ session: SessionSummary.describe("The new session.") }),
    run: async ({ projectId, prompt, profile }, ctx) => {
      return { session: await hostOf(ctx).start(projectId, prompt, { profile }) };
    },
  });

export const setProfile = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setProfile",
    agents: false,
    risk: "write",
    description:
      "Replaces the profile of a session started with sessions.startWithProfile (e.g. a " +
      "fresh appended prompt); a session without one can't be given one. It applies from the " +
      "session's next launch: a running session keeps its own until it stops and resumes, " +
      "unless `restart` asks for it before its next turn. Only the user may call it, never " +
      "an agent.",
    input: z.object({
      id: z.string().min(1).describe("The session's id."),
      profile: SessionProfile.describe("How the session runs from its next launch."),
      restart: z
        .boolean()
        .optional()
        .describe(
          "When the profile changes and the session's `claude` process runs: restart it " +
            "between turns (resuming its transcript), so its next turn has the new profile.",
        ),
    }),
    output: z.object({ session: SessionSummary.describe("The session.") }),
    run: async ({ id, profile, restart }, ctx) => {
      return { session: hostOf(ctx).setProfile(id, profile, restart === true) };
    },
  });
