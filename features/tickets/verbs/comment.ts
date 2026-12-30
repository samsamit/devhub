// A ticket's comment thread (spec 3.1): opt-in per project, as a `comments`
// field in its structure. Append-only: a comment is never edited or deleted
// (deleting the ticket deletes its thread), and dev-hub posts none itself.

import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Comment, COMMENT_MAX, type Author } from "../contract.ts";
import { threadOf, type Structure } from "../structure.ts";
import {
  authorOf,
  by,
  checkKey,
  checkMarkdown,
  emit,
  projectId,
  projectStore,
  pushToSource,
  ticketIn,
  ticketRef,
  upserted,
} from "../tickets.ts";

const PAGE = 50;
const PAGE_MAX = 200;

function mustHaveThread(structure: Structure, project: string) {
  if (!threadOf(structure)) {
    throw new VerbFailure(
      `project ${project}'s tickets have no comment thread; the user (or the lead) adds one ` +
        "with a comments field in its structure (hub.customise, tickets/structure)",
    );
  }
}

export const comment = defineVerb({
  name: "tickets.comment",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Posts one comment to a ticket's comment thread, where the project's structure has one " +
    "(a comments field). Markdown, up to 4,000 characters. dev-hub sets the author from the " +
    "call (the person, the lead, the session posting, an agent, or a trigger's action) and the time. Comments " +
    "are never edited or deleted, and nobody is notified. On a ticket kept in step with a " +
    "tracker that owns its thread, the comment is posted there first (under the key's user; " +
    "an agent's starts with a line saying so) and fails, kept as an unsent edit, when it " +
    "can't go out now. In a ticket's own session this " +
    "tool already knows the ticket. Emits tickets.commented and tickets.upserted (its " +
    "commentCount). Agents get back { seq } (the comment's place in the thread), not the " +
    "text; the UI and the CLI get the comment.",
  input: z.object({
    projectId,
    ticketId: ticketRef,
    text: z.string().describe("The comment, in markdown, up to 4,000 characters."),
    by,
    trigger: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "The name of the trigger posting: signs the comment 'Trigger: <name>'. Only the " +
          "triggers feature's own calls may set it; dev-hub fills it in. Omit it.",
      )
      .meta({ internal: true }),
  }),
  output: z.object({ comment: Comment.describe("The comment as stored.") }),
  agentReply: ({ comment }) => ({ seq: comment.seq }),
  run: async (input, ctx) => {
    const { store, structure } = await projectStore(ctx, input.projectId);
    mustHaveThread(structure, input.projectId);
    const found = ticketIn(store, input.projectId, input.ticketId);
    const { id, key } = found;
    const what = "comment on the ticket";
    checkKey(store, id, input.by, key, what);
    const text = input.text.trim();
    if (!text) throw new VerbFailure("a comment needs some text");
    checkMarkdown("the comment", text, COMMENT_MAX);
    // Only the triggers feature signs as a trigger: any other call naming one is refused.
    if (input.trigger !== undefined && ctx.from !== "triggers") {
      throw new VerbFailure("only the triggers feature posts as a trigger");
    }
    const author: Author =
      input.trigger !== undefined ? { kind: "trigger", name: input.trigger } : await authorOf(ctx);
    checkKey(store, id, input.by, key, what);
    // A thread its source owns: posted there first, stored with the source's id for it.
    const pushed = found.source?.owns.comments
      ? (await pushToSource(ctx, found, { comment: text }, author))?.comment
      : undefined;
    // After every await: the link may have gone; then one synchronous insert (spec 2.3).
    checkKey(store, id, input.by, key, what);
    const added = store.comment(id, author, pushed?.text ?? text, pushed?.externalId ?? null);
    if (!added) throw new VerbFailure(`the ticket ${key} was deleted`);
    emit(ctx, {
      type: "tickets.commented",
      ticketId: id,
      projectId: input.projectId,
      comment: added.comment,
    });
    upserted(ctx, added.ticket);
    return { comment: added.comment };
  },
});

export const comments = defineVerb({
  name: "tickets.comments",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "A page of a ticket's comment thread, oldest first: the latest comments, or those " +
    "before a seq for an older page; `more` says whether older ones exist. Empty where " +
    "the project's structure has no thread. Reads only.",
  input: z.object({
    projectId,
    ticketId: ticketRef,
    before: z
      .number()
      .int()
      .optional()
      .describe("A comment's seq: only comments before it (the next older page)."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(PAGE_MAX)
      .optional()
      .describe(`How many, ${PAGE} by default, at most ${PAGE_MAX}.`),
  }),
  output: z.object({
    comments: z.array(Comment).describe("The page, oldest first."),
    more: z.boolean().describe("Whether older comments exist before this page."),
  }),
  run: async (input, ctx) => {
    const { store, structure } = await projectStore(ctx, input.projectId);
    const { id } = ticketIn(store, input.projectId, input.ticketId);
    // A thread the structure no longer has stays stored and hidden (spec 2.4).
    if (!threadOf(structure)) return { comments: [], more: false };
    return store.comments(id, { before: input.before, limit: input.limit ?? PAGE });
  },
});
