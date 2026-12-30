import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { RosterCandidate, RosterRole } from "../contract.ts";
import { readCandidates, readRoster } from "../rooms.ts";

export const roster = defineVerb({
  name: "rooms.roster",
  // It reads the library's agent files as a project loads them; harness.read needs one.
  scope: { project: "projectId" },
  risk: "read",
  description:
    "The roles that can join a room in a project: the agents of dev-hub's library and of the " +
    "project's personal library, each with " +
    "its description, systemPrompt (replace or append), tools, model and effort, the fields " +
    "of its file a room ignores, and problems that keep it out. Use a role's name in " +
    "rooms.create and rooms.addMember. Also the project's waiting candidates (hiring): not " +
    "members yet; once the user hires one, add it by its hired role. Empty while the " +
    "harness or the library is off. Reads only.",
  input: z.object({
    projectId: z.string().min(1).describe("The project a room would run in."),
  }),
  output: z.object({
    roles: z.array(RosterRole).describe("The libraries' roles, by library, then name."),
    candidates: z
      .array(RosterCandidate)
      .describe("Waiting candidates of the project; empty while hiring is off."),
  }),
  run: async ({ projectId }, ctx) => {
    const roles = await readRoster(ctx, projectId);
    return {
      roles: roles.map(({ prompt: _prompt, key, ...role }) => ({ ...role, agentKey: key })),
      candidates: await readCandidates(ctx, projectId),
    };
  },
});
