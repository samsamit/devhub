import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { NewAttachment, NewFile } from "../attachments.ts";
import { FILES_PER_MESSAGE, IMAGES_PER_MESSAGE, SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

/** The label of an agent's message when no calling session is known (CLI, devhub mcp, rooms). */
const AN_AGENT = "an agent";

export const send = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.send",
    scope: { session: "id" },
    risk: "write",
    description:
      "Sends a message to a session or a subagent, written as in Claude Code: /name runs a " +
      "slash command or skill (sessions.commands lists them) and @path mentions a file. A " +
      "live session gets it at once: while Claude works, it reads the message within the " +
      "running turn once the current tool calls finish. An idle, stopped or failed one is " +
      "resumed from Claude Code's own transcript first, which starts its `claude` process " +
      "again. Images go along as attachments. For a subagent the message continues the same " +
      "subsession, as its `continuation` says: resume asks the parent session to pass the " +
      "text on to the subagent (Claude Code's SendMessage; text only), which goes on with its " +
      "full context in the background; fork (no agent id, or it was stopped) starts a new " +
      "agent seeded with the subagent's transcript, writing into the same subsession. " +
      "Returns the session or subagent. An agent may send only to a session in default or " +
      "plan mode, or in auto when the agent's session (or a chat it continues) started it: " +
      "one the user put in a looser mode (acceptEdits, dontAsk, bypassPermissions, or auto " +
      "for anyone else) takes messages from the user only. A message from an agent shows " +
      "in the chat as from that agent's session, not the user.",
    input: z
      .object({
        id: z.string().min(1).describe("The session's or subagent's id (from sessions.list)."),
        text: z.string().describe("The message to Claude; may be empty when images go along."),
        attachments: z
          .array(NewAttachment)
          .max(IMAGES_PER_MESSAGE)
          .optional()
          .describe(`Images (PNG, JPEG, GIF, WebP; at most ${IMAGES_PER_MESSAGE}, 5 MB each).`),
        files: z
          .array(NewFile)
          .max(FILES_PER_MESSAGE)
          .optional()
          .describe(
            `Other files, any type (at most ${FILES_PER_MESSAGE}, 10 MB each, 25 MB together): ` +
              "dev-hub copies each into its own folder for the session and Claude gets the copy's " +
              "path, not its content. A file in the project needs no copy: write @path.",
          ),
        from: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe(
            "Who the message is from when it isn't the user (e.g. dev-hub); the chat shows it " +
              "as from them. Ignored from an agent: an agent's message is always labelled with " +
              "its session's title, or 'an agent'.",
          ),
        steerKey: z
          .string()
          .optional()
          .describe(
            "The session's steer key, held by the feature that started it (a room delivering " +
              "a message): steers a session in auto as its own agent.",
          ),
      })
      .refine(
        (m) =>
          m.text.trim() !== "" || (m.attachments?.length ?? 0) > 0 || (m.files?.length ?? 0) > 0,
        { message: "write a message or attach an image or a file" },
      ),
    output: z.object({
      session: SessionSummary.describe("The session or subagent after the message was sent."),
    }),
    run: async ({ id, text, attachments, files, from, steerKey }, ctx) => {
      const host = hostOf(ctx);
      if (ctx.caller !== "agent") {
        // The person's own message: they follow the session from now on (T-68). Not
        // dev-hub's (`from`), nor a room's delivery of a post (`steerKey`).
        if (from === undefined && steerKey === undefined) host.engage(id);
        const session = await host.send(id, text, attachments, from, files);
        // The person writing to it has seen it; dev-hub's own messages (`from`) haven't.
        if (from === undefined) host.markRead(id);
        return { session: from === undefined ? (host.find(id) ?? session) : session };
      }
      // A looser mode is the user's grant for their own messages, not an agent's.
      host.refuseLooseForAgent(id, { session: ctx.session, steerKey });
      // An agent's message is never taken for the user's, nor for another sender's.
      const title = (ctx.session ? host.find(ctx.session)?.title : undefined)?.trim();
      // A session renamed "dev-hub" doesn't pass for dev-hub itself.
      const label = title && title.toLowerCase() !== "dev-hub" ? title : AN_AGENT;
      return { session: await host.send(id, text, attachments, label, files) };
    },
  });
