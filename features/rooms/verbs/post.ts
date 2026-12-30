import { defineVerb, VerbFailure } from "@dev-hub/core";
import { FILES_PER_MESSAGE, IMAGES_PER_MESSAGE, NewFile, NewImage } from "@dev-hub/core/pure";
import { z } from "zod";
import { keepAttachments } from "../attachments.ts";
import { ALL, LEAD, MAIN_LEAD, Message, USER } from "../contract.ts";
import { emit, flush, leadSession, personSpoke, recipientsOf, roomIn } from "../rooms.ts";
import { createRoomsStore } from "../store.ts";

export const post = defineVerb({
  name: "rooms.post",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Posts a message in a room, addressed `to` one member, `all` (every member but you) or " +
    "`user` (the person; starts no turn). Each recipient gets it as a new turn in its session. " +
    "Only the room's lead (and the main lead) writes to `user` of its own accord: a member " +
    "writes to `user` only to answer the user's message to it (or to all), naming it in " +
    "replyTo; its questions and reports go to `lead`. " +
    "The main lead posts as `main-lead` (leave `from` out); nothing is delivered to it. " +
    "In a member's session this tool already knows the room and the sender. `to: all` costs " +
    "every member a turn: use it only for what everyone needs. While the room is paused (the " +
    "loop guard) or Claude's usage limit holds, messages wait and go out in order later. A " +
    "post from the user resets the loop guard and resumes a paused room; after rooms.stop it goes out first, " +
    "with a notice that the user stopped the room. The user's message may carry images and " +
    "files, which wait with it and reach each recipient as in a session's chat. Agents get back " +
    "{ seq, recipients }: the message's number and each recipient's delivery, not the text; " +
    "the UI and the CLI get the whole message.",
  input: z
    .object({
      projectId: z.string().min(1).describe("The room's project."),
      roomId: z.string().min(1).describe("The room."),
      to: z.string().min(1).describe("A member's name, `all` or `user`."),
      text: z
        .string()
        .describe("The message; may be empty when the user attaches images or files."),
      attachments: z
        .array(NewImage)
        .max(IMAGES_PER_MESSAGE)
        .optional()
        .describe(
          `The user's images (PNG, JPEG, GIF, WebP; at most ${IMAGES_PER_MESSAGE}, 5 MB each): ` +
            "each recipient gets them inline.",
        )
        .meta({ internal: true }),
      files: z
        .array(NewFile)
        .max(FILES_PER_MESSAGE)
        .optional()
        .describe(
          `The user's other files (at most ${FILES_PER_MESSAGE}, 10 MB each, 25 MB together): ` +
            "each recipient's session gets its own copy, and Claude its path.",
        )
        .meta({ internal: true }),
      replyTo: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          "The #number of the message this one answers (its turn's header names it), so the " +
            "room shows the answer under it.",
        ),
      from: z
        .string()
        .min(1)
        .optional()
        .describe(
          "The sender's member key; dev-hub fills it in. Omitted: the user, or the main lead " +
            "from its own chat, posts.",
        ),
    })
    .refine(
      (m) => m.text.trim() !== "" || (m.attachments?.length ?? 0) > 0 || (m.files?.length ?? 0) > 0,
      { message: "write a message or attach an image or a file" },
    ),
  output: z.object({ message: Message.describe("The message, with its deliveries.") }),
  agentReply: ({ message }) => ({ seq: message.seq, recipients: message.recipients }),
  run: async ({ projectId, roomId, to, text, replyTo, from, attachments, files }, ctx) => {
    const store = createRoomsStore(ctx.db);
    const room = roomIn(store, projectId, roomId);
    let sender: string;
    if (from === undefined) {
      if (ctx.caller !== "agent") sender = USER;
      // The main lead's chat posts as itself: `ctx.session` is set by dev-hub's own tools only.
      else if (ctx.session && ctx.session === (await leadSession(ctx))) sender = MAIN_LEAD;
      else throw new VerbFailure("only a room's members post, from their own session's rooms_post");
    } else {
      // A main lead chat bound with the lead's key before room leads still posts, as itself,
      // while it is the lead's current chat and the call comes from it.
      const old = store.mainLeadKey();
      const main =
        old !== null &&
        old.key === from &&
        ctx.session !== undefined &&
        ctx.session === old.sessionId &&
        ctx.session === (await leadSession(ctx));
      const name = main ? MAIN_LEAD : store.memberByKey(roomId, from);
      if (!name) throw new VerbFailure("you aren't a member of this room");
      sender = name;
    }
    if (room.status === "proposed")
      throw new VerbFailure("the room waits for the user to start it");
    if (room.status === "closed") throw new VerbFailure("the room is closed");
    const left = room.members.find((m) => m.name === to && m.removedAt);
    if (left) throw new VerbFailure(`${to} was removed from the room; it gets no messages`);
    const names = room.members.filter((m) => !m.removedAt).map((m) => m.name);
    if (to !== ALL && to !== USER && !names.includes(to)) {
      throw new VerbFailure(
        `no member "${to}"; post to one of ${[...names, ALL, USER].join(", ")}`,
      );
    }
    if (to === sender) throw new VerbFailure("that's you; address another member, all or user");
    if (replyTo !== undefined && !store.hasSeq(roomId, replyTo)) {
      throw new VerbFailure(`no message #${replyTo} in this room to reply to`);
    }
    // The lead is the person's one contact (room-one-chat.md 3.1): a member answers them only.
    if (to === USER && sender !== USER && sender !== LEAD && sender !== MAIN_LEAD) {
      const asked = replyTo === undefined ? undefined : store.messageAt(roomId, replyTo);
      if (!asked || asked.from !== USER || (asked.to !== sender && asked.to !== ALL)) {
        throw new VerbFailure(
          "only the lead writes to the user; post to `lead`. To answer the user's message to " +
            "you, give its number in replyTo",
        );
      }
    }
    const attached = (attachments?.length ?? 0) + (files?.length ?? 0) > 0;
    // An agent names a path in its text: what dev-hub copies is what the person attached.
    if (attached && sender !== USER) {
      throw new VerbFailure("only the user's messages carry images and files; name a path instead");
    }
    const kept = await keepAttachments(ctx, attachments ?? [], files ?? []);
    const recipients = recipientsOf(room, sender, to);
    let message: Message;
    try {
      message = store.addMessage(roomId, sender, to, text, recipients, replyTo ?? null, null, kept);
    } catch (error) {
      // No message points to the files kept for it.
      if (kept) await ctx.files?.removeOwner(kept.id).catch(() => {});
      throw error;
    }
    emit(ctx, { type: "rooms.message", roomId, projectId, message });
    if (sender === USER) {
      // The user's first word after a stop goes out ahead of what agents posted meanwhile.
      if (room.stoppedAt) store.setFirstOut(roomId, message.id);
      personSpoke(ctx, store, room);
    } else if (to === USER) {
      // A message for the person: the room's lastForYou moved (the sidebar marks it).
      emit(ctx, { type: "rooms.upserted", room: store.get(roomId)! });
    }
    await flush(ctx, roomId);
    return { message: store.message(message.id)! };
  },
});
