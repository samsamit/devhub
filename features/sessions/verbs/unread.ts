// The person's read marks (T-56, unread.ts): read, unread as a reminder, a
// project's all read, and what a window shows. All the person's alone: an
// agent's reading is never the person seeing it.

import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

const Id = z
  .string()
  .min(1)
  .describe("The session's id (from sessions.list); a subsession's marks its top-level session.");

export const markRead = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.markRead",
    agents: false,
    risk: "write",
    scope: { session: "id" },
    description:
      "Marks a session read (unread false): the person has seen its last turn, and follows " +
      "the session from now on (only those become unread). Only the person calls it. Emits " +
      "sessions.upserted.",
    input: z.object({ id: Id }),
    output: z.object({ session: SessionSummary.describe("The top-level session, now read.") }),
    run: async ({ id }, ctx) => {
      // The person's own mark: they follow the session from now on (T-68).
      hostOf(ctx).engage(id);
      return { session: hostOf(ctx).markRead(id) };
    },
  });

export const markUnread = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.markUnread",
    agents: false,
    risk: "write",
    scope: { session: "id" },
    description:
      "Marks a session unread again, as the person's reminder to come back to it, or as a " +
      "feature's news for them (a room's message for the person marks its lead's session). " +
      "With unlessViewed, nothing changes while a focused window shows the session. Only the " +
      "person, or a feature on their behalf, calls it. Emits sessions.upserted.",
    input: z.object({
      id: Id,
      unlessViewed: z
        .boolean()
        .optional()
        .describe("Do nothing while a focused window of the person's shows the session."),
    }),
    output: z.object({ session: SessionSummary.describe("The top-level session.") }),
    run: async ({ id, unlessViewed }, ctx) => ({
      session: hostOf(ctx).markUnread(id, unlessViewed === true),
    }),
  });

export const markAllRead = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.markAllRead",
    agents: false,
    risk: "write",
    scope: { project: "projectId" },
    description:
      "Marks every session of a project read. Only the person calls it. Emits " +
      "sessions.upserted for each that was unread.",
    input: z.object({ projectId: z.string().min(1).describe("The project (from projects.list).") }),
    output: z.object({ ids: z.array(z.string()).describe("The sessions that were unread.") }),
    run: async ({ projectId }, ctx) => ({ ids: hostOf(ctx).markAllRead(projectId) }),
  });

export const viewing = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.viewing",
    agents: false,
    risk: "write",
    // Names sessions of any project, and only the person's own browser calls it.
    scope: "beyond",
    description:
      "The person's browser window says which sessions it shows in a pane while it has " +
      "focus (empty: none, or the window lost focus). Those sessions are read, and a turn " +
      "that ends while a window shows them stays read. One the person opened is one they " +
      "follow from now on: only those become unread. The report holds for 90 seconds; " +
      "the window renews it. Only the person's browser calls it.",
    input: z.object({
      window: z.string().min(1).max(100).describe("The window's own random id."),
      ids: z.array(z.string().min(1)).max(20).describe("The sessions or subsessions it shows."),
      byAgent: z
        .array(z.string().min(1))
        .max(20)
        .optional()
        .describe(
          "Of ids, those shown only in a view an agent opened (hub.openView): looked at, " +
            "but not sessions the person opened, so they don't start following them.",
        ),
    }),
    output: z.object({}),
    run: async ({ window, ids, byAgent }, ctx) => {
      hostOf(ctx).viewing(window, ids, byAgent);
      return {};
    },
  });
