import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { NewAttachment, NewFile } from "../attachments.ts";
import {
  BoundVerb,
  Contact,
  FILES_PER_MESSAGE,
  IMAGES_PER_MESSAGE,
  SessionRole,
  SessionSummary,
} from "../chat.ts";
import type { HostOf } from "../host.ts";

/**
 * The modes a call may ask for. sessions.start is a "write" verb that agents get
 * as a tool, so it never takes a mode that asks less than "default": a looser one
 * is the user's call, made with sessions.setStartMode (for every new session
 * started without a mode) or sessions.setPermissionMode (both risk approve).
 */
export const ASKED_MODES = ["default", "plan"] as const;
const AskedMode = z.enum(ASKED_MODES);

export const start = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.start",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Starts a new Claude Code session in a project's folder (or, with directory, in one of " +
      "its tickets' workspaces inside it) with a first prompt. Runs the " +
      "user's installed `claude` on their own login with the project's settings, CLAUDE.md and " +
      "skills. It runs in the permission mode asked for (default or plan), else in the user's " +
      "start mode (sessions.startMode: default, plan or auto): tool calls that need approval " +
      "wait for sessions.answer; only the user can loosen the mode, with " +
      "sessions.setPermissionMode or sessions.setStartMode. The prompt may start with a /command and mention @files, " +
      "as in Claude Code. Returns at once with the session (status starting); follow it with " +
      "sessions.transcript and the sessions.* events. `role`, `boundVerbs` and `briefs` are the user's " +
      "alone (an agent's call with them is refused): a feature passes them on the user's OK, " +
      "or binds its own verb narrowed to one item. Started from a session's own dev-hub tools, the new session records that " +
      "session as its startedBy, which may keep messaging and stopping it in auto mode.",
    input: z.object({
      projectId: z.string().min(1).describe("The project to run in (an id from projects.list)."),
      prompt: z.string().min(1).describe("The first message to Claude; also the session's title."),
      model: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe("A model value from sessions.commands; omit or null for the user's default."),
      effort: SessionSummary.shape.effort
        .optional()
        .describe("low, medium, high or max; omit or null for the model's default."),
      permissionMode: AskedMode.optional().describe(
        "default (asks before edits and commands) or plan (only reads and plans); omit for " +
          "the user's start mode. Looser modes are the user's to choose.",
      ),
      attachments: z
        .array(NewAttachment)
        .max(IMAGES_PER_MESSAGE)
        .optional()
        .describe("Images to send with the prompt (PNG, JPEG, GIF, WebP; 5 MB each)."),
      files: z
        .array(NewFile)
        .max(FILES_PER_MESSAGE)
        .optional()
        .describe(
          "Other files to send with the prompt, any type (10 MB each, 25 MB together): copied " +
            "into the session's own folder; Claude gets the copies' paths.",
        ),
      role: SessionRole.optional().describe(
        "Start the session as this role (an agent file's prompt and tool limits); kept for " +
          "every resume. Pass the file's model and effort in model and effort. Users only.",
      ),
      boundVerbs: z
        .array(BoundVerb)
        .optional()
        .describe(
          "Verbs added to the session's dev-hub tools with these fields filled in and hidden " +
            "from Claude (never approve or user-only verbs). Users only.",
        ),
      briefs: z
        .array(BoundVerb)
        .optional()
        .describe(
          "Read verbs the session's brief is built from at every launch and resume: each is " +
            "called with these fields and the session's id (sessionId) and answers " +
            "{ brief: string | null }; the parts are appended to its system prompt, which " +
            "compaction keeps (sessions.brief shows the text). Users only.",
        ),
      directory: z
        .string()
        .min(1)
        .optional()
        .describe(
          "The absolute folder to run in, when not the project's own: one of the project's " +
            "ticket workspaces, inside its folder (workspaces.get knows it). Anything else is " +
            "refused. Omit for the project folder.",
        ),
      steerKey: z
        .string()
        .min(16)
        .optional()
        .describe(
          "A secret the starting feature keeps: a sessions.send or sessions.stop carrying it " +
            "may steer the session in auto mode as its own agent (a room's deliveries). Never " +
            "shown in an output or an event. Users only.",
        ),
      contact: Contact.optional().describe(
        "How the session may reach the person; omitted: all. A room starts its members with " +
          "permissions. Users only.",
      ),
    }),
    output: z.object({ session: SessionSummary.describe("The new session.") }),
    run: async (input, ctx) => {
      const { projectId, prompt, model, effort, permissionMode, attachments, role, boundVerbs } =
        input;
      // A role session, a bound write tool or a steer key only on the user's OK (D10, ADR 0002).
      if (
        ctx.caller === "agent" &&
        (role || boundVerbs?.length || input.briefs?.length || input.steerKey || input.contact)
      ) {
        throw new VerbFailure(
          "only the user starts a session as a role, with bound verbs, a brief, a steer key or a contact " +
            "(e.g. by OKing a room)",
        );
      }
      return {
        session: await hostOf(ctx).start(projectId, prompt, {
          model,
          effort,
          permissionMode,
          attachments,
          ...(input.files?.length ? { files: input.files } : {}),
          role,
          boundVerbs,
          ...(input.briefs ? { briefs: input.briefs } : {}),
          steerKey: input.steerKey,
          ...(input.contact ? { contact: input.contact } : {}),
          ...(input.directory !== undefined ? { directory: input.directory } : {}),
          // Only from the calling session's own tools: never an input, so no caller can
          // claim another session started its work.
          // An agent's call is the session's own agent at work; a user's call carrying a
          // session is a schedule or trigger that session made (T-65).
          ...(ctx.session
            ? { startedBy: ctx.session, startedDirectly: ctx.caller === "agent" }
            : {}),
        }),
      };
    },
  });
