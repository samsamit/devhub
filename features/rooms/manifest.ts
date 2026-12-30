// Rooms (agent teams, D10, slice 1): a team of agents on one goal in one
// project, each member a library role running as its own session, with addressed
// messages delivered as turns. A room starts at once with its own lead, which
// adds and removes members (docs/specs/room-members.md). No budgets: Claude's usage limit and the loop guard are the only limits.

import { defineFeature } from "@dev-hub/core";
import { roomContext } from "./context.ts";
import {
  accountChanged,
  deliverOverdue,
  moveLeads,
  nameBriefs,
  roleAgents,
  setTimerContext,
  stopTimer,
} from "./rooms.ts";
import {
  archiveLeft,
  forgetStatuses,
  leadTalked,
  messagePosted,
  roomChanged,
  sessionChanged,
} from "./news.ts";
import { migrations } from "./store.ts";
import { approve } from "./verbs/approve.ts";
import { close } from "./verbs/close.ts";
import { create } from "./verbs/create.ts";
import { decline } from "./verbs/decline.ts";
import { list, messages } from "./verbs/list.ts";
import { addMember, removeMember } from "./verbs/members.ts";
import { post } from "./verbs/post.ts";
import { resume } from "./verbs/resume.ts";
import { roster } from "./verbs/roster.ts";
import { stop } from "./verbs/stop.ts";
import { sessionBrief } from "./verbs/session-brief.ts";
import { setPauseAfter, settings } from "./verbs/settings.ts";

export default defineFeature({
  name: "rooms",
  description:
    "Rooms: a team of agents on one goal in one project. A room is its goal plus its own " +
    "lead session (member `lead`, the lead's profile kept to the room's project), and " +
    "members, each a hired role (an agent file in dev-hub's library, rooms.roster) running " +
    "as its own session. rooms.create starts a room at once, with no OK to wait for " +
    "(optionally its first members, and a ticket to work: ticketId). The room's lead adds " +
    "members with rooms.addMember (a role and its part) and removes them with " +
    "rooms.removeMember as the work needs them; when no hired role fits, it asks the " +
    "recruiter (hiring.request) and adds the agent once the user hires it. The room's log " +
    "shows each change. Messages to `lead` go to the room's lead, never to the main lead's " +
    "chat. The user talks to the room's lead: what it writes as a turn ends is logged as its " +
    "message to `user`, and their answer to its question as theirs to `lead`. Members report " +
    'to it, and `to: "user"` from a ' +
    "member is only an answer to the user's own message to that member (with replyTo). " +
    "The main lead reads rooms with rooms.messages, posts in them as `main-lead`, and " +
    "hears from a room lead only in its wake reports. Use a room when the work splits into " +
    "parts that narrower agents do better than one session (parallel reviewers; plan, " +
    "build, review). Messages are addressed (`to` a member, `all` or `user`) and each " +
    "recipient gets only what is sent to it, as a new turn, because every turn costs usage: " +
    "address one member when one is enough. Post with rooms.post; follow a room with " +
    "rooms.list and rooms.messages. A room pauses after rooms.settings' pauseAfter messages " +
    "without the user, and deliveries wait while Claude's usage limit holds. rooms.stop halts a " +
    "room heading the wrong way: it interrupts every session's turn, drops waiting messages " +
    "and waits for the user's next post, which everyone addressed hears first. rooms.close " +
    "stops the members and the room's lead and archives their sessions. Rooms proposed before rooms were created at " +
    "once wait for the user to start (rooms.approve) or decline them.",
  summary: "Teams of agents in rooms: a room's lead adds members as the work needs them.",
  requires: ["projects", "sessions", "harness"],
  verbs: [
    roster,
    create,
    addMember,
    removeMember,
    approve,
    decline,
    list,
    messages,
    post,
    resume,
    stop,
    close,
    settings,
    setPauseAfter,
    sessionBrief,
  ],
  migrations,
  // A room the person attaches to a chat message (context-picker.md).
  context: [roomContext],
  // A room the main lead joined before room leads gets a lead of its own first
  // (docs/specs/room-lead.md 5); then messages that waited while dev-hub was down go out.
  start: async (ctx) => {
    setTimerContext(ctx);
    await moveLeads(ctx).catch((error: unknown) =>
      console.error("dev-hub: moving rooms' leads failed", error),
    );
    await nameBriefs(ctx).catch((error: unknown) =>
      console.error("dev-hub: naming rooms' session briefs failed", error),
    );
    // Members that left while their session still worked, or before T-96.
    await archiveLeft(ctx).catch((error: unknown) =>
      console.error("dev-hub: archiving the sessions of rooms' former members failed", error),
    );
    void deliverOverdue(ctx);
  },
  stop: () => {
    stopTimer();
    forgetStatuses();
  },
  // A switch to an account with room delivers what waited for the old one's reset; a
  // message for the person marks the lead's session unread; what the lead and the person
  // say to each other outside posts joins the log; a member's failure goes to the lead
  // (docs/specs/room-one-chat.md 3.3 to 3.5); the session of one that left is archived.
  on: {
    "sessions.account": accountChanged,
    "rooms.message": messagePosted,
    "sessions.item": leadTalked,
    "sessions.upserted": sessionChanged,
    "rooms.upserted": roomChanged,
  },
  agents: roleAgents,
});
