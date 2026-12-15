// Sidebar groups: the user's own folders of a project's top-level sessions.

import { randomUUID } from "node:crypto";
import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { SessionGroup, SessionSummary, type SessionsEvent } from "../chat.ts";
import { createHousekeeping } from "../housekeeping.ts";

const Name = z.string().trim().min(1).max(80).describe("The group's name.");

export const listGroups = defineVerb({
  name: "sessions.listGroups",
  scope: "free",
  risk: "read",
  description:
    "Lists the user's sidebar groups in their order, each in one project (projectId). A " +
    "session's groupId says which it is in; sessions in no group show under their project. " +
    "Reads only.",
  input: z.object({}),
  output: z.object({ groups: z.array(SessionGroup).describe("The groups, first to last.") }),
  run: async (_input, ctx) => ({ groups: createHousekeeping(ctx.db).listGroups() }),
});

export const createGroup = defineVerb({
  name: "sessions.createGroup",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Creates a sidebar group in a project, last in the order. A group holds that project's " +
    "top-level sessions (sessions.moveToGroup). Returns the group.",
  input: z.object({
    name: Name,
    projectId: z.string().min(1).describe("The project it belongs to (an id from projects.list)."),
  }),
  output: z.object({ group: SessionGroup.describe("The group.") }),
  run: async ({ name, projectId }, ctx) => {
    if (!ctx.call) throw new Error("sessions.createGroup needs ctx.call to reach projects.list");
    // A shown project only: a group in a hidden folder would never show.
    const { projects } = (await ctx.call("projects.list", {})) as {
      projects: { id: string }[];
    };
    if (!projects.some((p) => p.id === projectId)) {
      throw new VerbFailure(`there is no project with id "${projectId}"`);
    }
    const group = createHousekeeping(ctx.db).createGroup(randomUUID(), name, projectId);
    ctx.emit({ type: "sessions.groupUpserted", group } satisfies SessionsEvent);
    return { group };
  },
});

export const renameGroup = defineVerb({
  name: "sessions.renameGroup",
  agents: false,
  risk: "write",
  description: "Renames a sidebar group. Returns the group.",
  input: z.object({ id: z.string().min(1).describe("The group's id."), name: Name }),
  output: z.object({ group: SessionGroup.describe("The group.") }),
  run: async ({ id, name }, ctx) => {
    const group = createHousekeeping(ctx.db).renameGroup(id, name);
    ctx.emit({ type: "sessions.groupUpserted", group } satisfies SessionsEvent);
    return { group };
  },
});

export const removeGroup = defineVerb({
  name: "sessions.removeGroup",
  agents: false,
  risk: "write",
  description:
    "Deletes a sidebar group. Its sessions are kept and go back under their projects. " +
    "Returns those sessions.",
  input: z.object({ id: z.string().min(1).describe("The group's id.") }),
  output: z.object({
    sessions: z.array(SessionSummary).describe("The group's former sessions."),
  }),
  run: async ({ id }, ctx) => {
    const sessions = createHousekeeping(ctx.db).removeGroup(id);
    for (const session of sessions) {
      ctx.emit({ type: "sessions.upserted", session } satisfies SessionsEvent);
    }
    ctx.emit({ type: "sessions.groupRemoved", id } satisfies SessionsEvent);
    return { sessions };
  },
});

export const reorderGroups = defineVerb({
  name: "sessions.reorderGroups",
  agents: false,
  risk: "write",
  description:
    "Sets the order of the sidebar groups: pass every group id once, first to last. Returns " +
    "the groups in their new order.",
  input: z.object({
    ids: z.array(z.string().min(1)).describe("Every group id, in the new order."),
  }),
  output: z.object({ groups: z.array(SessionGroup).describe("The groups, first to last.") }),
  run: async ({ ids }, ctx) => {
    const housekeeping = createHousekeeping(ctx.db);
    for (const group of housekeeping.reorderGroups(ids)) {
      ctx.emit({ type: "sessions.groupUpserted", group } satisfies SessionsEvent);
    }
    return { groups: housekeeping.listGroups() };
  },
});

export const moveToGroup = defineVerb({
  name: "sessions.moveToGroup",
  scope: { session: "id" },
  risk: "write",
  description:
    "Moves a top-level session into one of its project's sidebar groups, or with groupId " +
    "null back under its project. Subsessions stay with their parent. Returns the session.",
  input: z.object({
    id: z.string().min(1).describe("A top-level session's id."),
    groupId: z
      .string()
      .min(1)
      .nullable()
      .describe(
        "A group of the session's project (from sessions.listGroups), or null for no group.",
      ),
  }),
  output: z.object({ session: SessionSummary.describe("The session in its new place.") }),
  run: async ({ id, groupId }, ctx) => {
    const session = createHousekeeping(ctx.db).moveToGroup(id, groupId);
    ctx.emit({ type: "sessions.upserted", session } satisfies SessionsEvent);
    return { session };
  },
});

export const groupVerbs = [
  listGroups,
  createGroup,
  renameGroup,
  removeGroup,
  reorderGroups,
  moveToGroup,
];
