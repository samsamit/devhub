import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Contact, SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const setBrief = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setBrief",
    scope: { session: "id" },
    risk: "write",
    // What it names goes into the session's system prompt: never an agent's to choose.
    agents: false,
    description:
      "Names a read verb a top-level session's brief is built from: at every launch and " +
      "resume dev-hub calls it with the `bind` fields and the session's id (sessionId), and " +
      "appends its { brief } answer to the session's system prompt, which compaction keeps " +
      "(features use it for a ticket's or a room's essentials). Replaces an earlier one of the " +
      "same verb; bind null takes it off. A running session gets the change at its next " +
      "launch or resume, not before. Only the user may call it, never an agent.",
    input: z.object({
      id: z.string().min(1).describe("The top-level session's id."),
      verb: z.string().min(1).describe("A read verb answering { brief: string | null }."),
      bind: z
        .record(z.string(), z.unknown())
        .nullable()
        .describe("The verb's input fields besides sessionId; null takes the verb off."),
    }),
    output: z.object({ session: SessionSummary.describe("The session.") }),
    run: async ({ id, verb, bind }, ctx) => ({
      session: hostOf(ctx).setBrief(id, { verb, bind }),
    }),
  });

export const brief = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.brief",
    scope: { session: "id" },
    risk: "read",
    // For the person's view of a session: its agent has the brief in its own prompt.
    agents: false,
    description:
      "The brief a session's system prompt carried at its last launch or resume (the ticket " +
      "or room it works on, as dev-hub's features wrote it then), and when it was built; " +
      "null when it had none. Read-only: it is built again at the next launch.",
    input: z.object({ id: z.string().min(1).describe("The session's id.") }),
    output: z.object({
      brief: z
        .object({
          text: z.string().describe("The text appended to the system prompt."),
          at: z.string().describe("When it was built (ISO 8601)."),
        })
        .nullable()
        .describe("The brief, or null."),
    }),
    run: async ({ id }, ctx) => ({ brief: hostOf(ctx).brief(id) }),
  });

export const setContact = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setContact",
    scope: { session: "id" },
    risk: "write",
    // Who may reach the person is the person's to set, never an agent's.
    agents: false,
    description:
      "Sets how a top-level session may reach the person: all (the default: questions, and " +
      "its finished and failed turns are news), asks (questions, and only a failure is news; " +
      "a room's lead) or permissions (no questions, no turn of its own is news; a room's " +
      "member). A permission request reaches the person in every case. A running session " +
      "loses or gets the question tool at its next launch or resume. Only the user may call " +
      "it, never an agent. Emits sessions.upserted.",
    input: z.object({
      id: z.string().min(1).describe("The top-level session's id."),
      contact: Contact,
    }),
    output: z.object({ session: SessionSummary.describe("The session.") }),
    run: async ({ id, contact }, ctx) => ({ session: hostOf(ctx).setContact(id, contact) }),
  });
