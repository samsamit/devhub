// The shared contract for rooms: what the server sends and the UI shows.
// Server and UI both import these schemas (D13: events carry the changed item).
// A member's key never appears here: it is in no output and no event.

import { z } from "zod";

/** Names a member can't take: the lead's, the main lead's and the two addresses. */
export const LEAD = "lead";
/**
 * The sender the person's main lead posts as (docs/specs/room-lead.md): no
 * member, never addressed, never delivered to.
 */
export const MAIN_LEAD = "main-lead";
export const ALL = "all";
export const USER = "user";
/**
 * The sender dev-hub's own messages to a room's lead post as: a member's
 * failure, a message between agents that wasn't delivered (room-one-chat.md
 * 3.4). No member, never addressed.
 */
export const DEV_HUB = "dev-hub";
export const RESERVED_NAMES: readonly string[] = [LEAD, MAIN_LEAD, ALL, USER, DEV_HUB];

/**
 * The room contract: the rules that tell a member how to talk in a room. They
 * are the same in every room and reach a member in its first message (the
 * join brief), never in its system prompt. The join brief is written from
 * this text, and a role's make-up page shows it from here.
 */
export const ROOM_CONTRACT =
  "How the room works: report to the member who asked, and to `lead` when your part is " +
  "done. Post with the rooms_post tool, giving `to` (a member's name, `all` or `user`) and " +
  "`text`. You receive only messages addressed to you (or to all); " +
  'each arrives as a new turn headed [room "…" · from … · to …]. If you need something ' +
  "you weren't sent, read the log with rooms_messages. When you answer a message, give " +
  "`replyTo` (the #number in its header) so the room shows your answer under it. " +
  "`to: all` costs every other " +
  "member a turn, so use it only for what everyone needs. Take questions and problems to `lead`, who decides " +
  "whether the user is needed; state the decision needed in one line, then what you found, why it " +
  "matters and links to the files, PR or ticket it concerns, so the lead can ask the user " +
  "without looking it up. Write to `user` only to answer a message the user sent you, " +
  "with its `replyTo`.";

export const MemberName = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes")
  .describe("The member's name in the room, unique in it (e.g. builder, reviewer-2).");

export const RoomStatus = z
  .enum(["proposed", "open", "paused", "closed"])
  .describe(
    "proposed: a proposal from before rooms were created at once (T-67), waiting for the " +
      "user to start it (rooms.approve) or decline it, nothing runs; open: members " +
      "work and messages are delivered; paused: deliveries wait until the user posts or " +
      "resumes, after the loop guard's count or a stop (stoppedAt); closed: members stopped, " +
      "the log stays.",
  );
export type RoomStatus = z.infer<typeof RoomStatus>;

export const Member = z.object({
  name: z
    .string()
    .describe("The member's name in the room; `lead` is the room's own lead session."),
  role: z
    .string()
    .describe(
      "The library role it runs as (<plugin>:<name> from rooms.roster); `lead` for the lead.",
    ),
  sessionId: z
    .string()
    .nullable()
    .describe(
      "Its dev-hub session once the room opened (the room lead's for `lead`); null before.",
    ),
  candidate: z
    .object({
      id: z.string().describe("The candidate (hiring.get)."),
      revision: z.number().int().describe("The revision the proposal named."),
    })
    .nullable()
    .optional()
    .describe(
      "For a proposal from before: the waiting candidate this member is; its role is the " +
        "name it would be hired as. Null for a hired role.",
    ),
  part: z
    .string()
    .nullable()
    .optional()
    .describe("Its own part in the room's goal, as whoever added it gave it; null when none."),
  removedAt: z
    .string()
    .nullable()
    .optional()
    .describe(
      "When it was removed (rooms.removeMember): its session stopped and was archived, it gets " +
        "no more messages and can't post; its transcript and messages stay. Null while it is a member.",
    ),
});
export type Member = z.infer<typeof Member>;

export const Room = z.object({
  id: z.string().describe("The room's id."),
  projectId: z.string().describe("The one project every member (but the lead) works in."),
  title: z.string().describe("Short title."),
  goal: z.string().describe("What the room is for: every member's brief."),
  status: RoomStatus,
  proposedBy: z
    .enum(["user", "agent"])
    .describe("Who created it (or proposed it, before T-67): the user or an agent."),
  sincePerson: z
    .number()
    .describe(
      "Messages delivered since the user last posted; the room pauses when it reaches the " +
        "pauseAfter setting.",
    ),
  stoppedAt: z
    .string()
    .nullable()
    .optional()
    .describe(
      "When the room was stopped (rooms.stop; it is paused then): its sessions' turns were " +
        "interrupted and what waited was dropped. The user's next post goes out first and " +
        "resumes it. Null when not stopped.",
    ),
  members: z
    .array(Member)
    .describe("The members, in the order they joined; removed ones stay, with removedAt."),
  lastForYou: z
    .number()
    .nullable()
    .describe(
      "The seq of the latest message addressed to the user; null when there is none. The " +
        "user's browser compares it with what they last saw.",
    ),
  createdAt: z.string().describe("ISO timestamp."),
  updatedAt: z.string().describe("ISO timestamp of the last change."),
});
export type Room = z.infer<typeof Room>;

export const Delivery = z
  .enum(["delivered", "waiting", "not delivered"])
  .describe(
    "delivered: it reached the member as a turn; waiting: held while the room is paused or " +
      "Claude's usage limit holds, sent in order later; not delivered: the member's session " +
      "refused it (e.g. the user put it in a looser permission mode, which takes only the " +
      "user's messages) or is gone, or the room was stopped before it went out. The user can pass it on by posting it.",
  );
export type Delivery = z.infer<typeof Delivery>;

/** A member added or removed, as the room's log records it (docs/specs/room-members.md 2). */
export const MemberChange = z.object({
  action: z.enum(["added", "removed"]).describe("What happened to the member."),
  member: z.string().describe("The member's name in the room."),
  role: z.string().describe("Its role (<plugin>:<agent>)."),
  reason: z
    .string()
    .nullable()
    .describe("Why, as whoever made the change gave it; null when none."),
});
export type MemberChange = z.infer<typeof MemberChange>;

/** An image or file the person attached to a message (T-123), kept with the room. */
export const MessageAttachment = z.object({
  id: z.string().describe("Its id in dev-hub's file store; an image shows at /api/files/<id>."),
  kind: z
    .enum(["image", "file"])
    .describe(
      "image: each recipient gets it inline; file: each recipient's session gets its own " +
        "copy, and Claude its path.",
    ),
  name: z.string().describe("Its name, unique within the message."),
  type: z
    .string()
    .describe("Its type, read from the bytes (application/octet-stream if not media)."),
  size: z.number().describe("Bytes."),
});
export type MessageAttachment = z.infer<typeof MessageAttachment>;

export const Message = z.object({
  id: z.string().describe("The message's id."),
  roomId: z.string().describe("Its room."),
  seq: z.number().describe("Its place in the room's log, from 1."),
  from: z
    .string()
    .describe(
      "Who posted it: a member's name, `user`, `main-lead`, or `dev-hub` (dev-hub's own word " +
        "to the lead: a member failed, or a message between agents wasn't delivered).",
    ),
  to: z.string().describe("A member's name, `all` (every member but the sender) or `user`."),
  text: z.string().describe("The message."),
  recipients: z
    .record(z.string(), Delivery)
    .describe(
      "Each recipient member and how its delivery stands; empty for a message to user " +
        "and for the user's answer to the lead's question, which the lead had from its question.",
    ),
  replyTo: z
    .number()
    .nullable()
    .optional()
    .describe("The seq of the message this one answers, when its sender named it; else null."),
  change: MemberChange.nullable()
    .optional()
    .describe("Set when this entry records a member added or removed, not a message."),
  attachments: z
    .array(MessageAttachment)
    .optional()
    .describe("The images and files the person attached, when there are any."),
  truncated: z
    .boolean()
    .optional()
    .describe(
      "Set by rooms.messages when `text` is only the message's summary and start; ask for " +
        "its seq in `seqs` (or `full: true`) to read it whole. Never in events.",
    ),
  length: z.number().optional().describe("The whole text's length, on a truncated message."),
  createdAt: z.string().describe("ISO timestamp."),
});
export type Message = z.infer<typeof Message>;

/** A library role, as the roster lists it. */
export const Role = z.object({
  name: z
    .string()
    .describe("The role's name as rooms.create and rooms.addMember take it: <plugin>:<agent>."),
  description: z.string().nullable().describe("What the role does (its file's description)."),
  systemPrompt: z
    .enum(["replace", "append"])
    .describe(
      "How the role's prompt is used (its file's systemPrompt, default replace): replace makes " +
        "it the whole system prompt; append adds it to Claude Code's own.",
    ),
  tools: z
    .array(z.string())
    .nullable()
    .describe("The built-in tools it may use; null for all of them."),
  disallowedTools: z.array(z.string()).nullable().describe("Built-in tools it may not use."),
  model: z.string().nullable().describe("Its model; null for the user's default."),
  effort: z.string().nullable().describe("Its reasoning effort; null for the default."),
  ignored: z
    .array(z.string())
    .describe(
      "Fields of its file a room never passes on (permissionMode, hooks, mcpServers): members " +
        "start in the user's start mode (default, plan or auto), never the file's, and run no " +
        "hooks or servers of the file's.",
    ),
  problems: z.array(z.string()).describe("Why it can't join a room; empty when it can."),
  path: z.string().describe("The agent file's path."),
});
export type Role = z.infer<typeof Role>;

/** A role as rooms.roster lists it: with the key of the dev-hub agent its members run as. */
export const RosterRole = Role.extend({
  agentKey: z
    .string()
    .describe(
      "The key of the dev-hub agent its members run as, whose tool switches they get " +
        "(hub.setAgentTool's agent): the role's name, or for a personal library's role " +
        "<name>@<projectId>.",
    ),
});

/** A waiting candidate of the project (hiring, docs/specs/hiring.md): hired, it can be added. */
export const RosterCandidate = z.object({
  id: z.string().describe("The candidate's id (hiring.get)."),
  name: z.string().describe("The agent's name."),
  description: z.string().nullable().describe("What it would do."),
  hiredAs: z
    .string()
    .describe(
      "The role it becomes when hired to its destination: dev-hub:<name> or personal:<name>.",
    ),
  revision: z.number().int().describe("Its revision now."),
  asks: z.array(z.string()).describe("The fields it asks for that widen what agents may do."),
});
export type RosterCandidate = z.infer<typeof RosterCandidate>;

/** The rooms settings. */
export const Settings = z.object({
  pauseAfter: z
    .number()
    .int()
    .min(0)
    .describe(
      "A room pauses after this many messages delivered without a message from the user; " +
        "0 never pauses. Default 40.",
    ),
});
export type Settings = z.infer<typeof Settings>;

/** The events this feature emits; each carries the changed item (D13). */
export type RoomsEvent =
  | { type: "rooms.upserted"; room: Room }
  | { type: "rooms.removed"; roomId: string; projectId: string }
  | { type: "rooms.message"; roomId: string; projectId: string; message: Message }
  | { type: "rooms.settings"; settings: Settings };
