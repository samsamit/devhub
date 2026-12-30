// The lead (board layer 3): one Claude session dev-hub runs in its own folder
// that the user talks to and that hands work to sessions in the projects the
// user lets it see. It works only through dev-hub's verbs (P4: it can do what
// the user can, except approve). `createLeadFeature` takes the folder in tests.

import { defineFeature } from "@dev-hub/core";
import {
  defaultLeadDir,
  hideOwnFolder,
  LEAD_AGENT,
  migrations,
  projectNotesMigration,
  stampLeadProfile,
} from "./lead.ts";
import { notes, projectNotes, setNotes, setProjectNotes } from "./verbs/notes.ts";
import { report } from "./verbs/report.ts";
import { newChat, start } from "./verbs/start.ts";
import { chat, status } from "./verbs/status.ts";
import { setVisible, visible } from "./verbs/visible.ts";
import { wakeVerbs } from "./verbs/wake.ts";
import { createWake, driversMigration, restartMigration, wakeMigration } from "./wake.ts";
import { roomLeadMigration, stampRoomLeads } from "./room-lead.ts";
import { endRoomLead, roomScope, startRoomLead, tookOverRoom } from "./verbs/room-lead.ts";

export function createLeadFeature(options: { dir?: () => string } = {}) {
  const dir = options.dir ?? defaultLeadDir;
  const wake = createWake();
  return defineFeature({
    name: "lead",
    description:
      "The lead: one Claude session in dev-hub's own folder that the user talks to first and " +
      "that hands work to sessions in their projects. It has no file, edit or shell tools; " +
      "its tools are dev-hub's read and write verbs that the user's tool switches leave on " +
      "(all by default), kept to the projects the user lets it see. It starts and follows sessions there; permission prompts in them still go to the " +
      "user, and it never approves anything. lead.start starts or resumes it, " +
      "lead.setVisible (the user's call) sets which projects it sees, lead.visible lists them. " +
      "It remembers across chats through short general notes (lead.notes, lead.setNotes) given " +
      "to every chat in its system prompt, and notes per project (lead.projectNotes, " +
      "lead.setProjectNotes) it reads before acting in a project; lead.newChat (the user's call) starts a new chat that " +
      "knows the one before it unless told to forget it; lead.status lists the sessions it " +
      "started, lead.chat reads an earlier chat. It asks the user with buttons. It wakes when a " +
      "session it started finishes, asks the user or fails, unless the user has written in that " +
      "session since the lead last sent there (lead.status's reportsToLead): dev-hub sends it one batched " +
      "report from dev-hub once it is idle and Claude's usage limit allows; lead.setWake (the " +
      "user's call) turns that off, and wakes pause after lead.wakeGuard's pauseAfter turns " +
      "in a row without the user (lead.setWakeGuard, lead.resumeWakes: the user's). Each room " +
      "has a lead session of its own (lead.startRoomLead, which the rooms feature calls as " +
      "a room starts): the lead's profile kept to the room's project, its notes read-only; " +
      "it adds and removes the room's members as the work needs them; the room's " +
      "messages to `lead` go to it, and the main lead hears from it only in wake reports, " +
      "on the turns the main lead's own posts start, until the user posts in the room. " +
      "lead.report (the triggers feature calls it) adds a trigger's report to the next wake.",
    summary: "One Claude session you talk to first; it hands work to sessions in your projects.",
    requires: ["projects", "sessions"],
    verbs: [
      start(dir),
      newChat(dir),
      visible,
      setVisible,
      status,
      chat,
      notes,
      setNotes,
      projectNotes,
      setProjectNotes,
      ...wakeVerbs(wake),
      report(wake),
      startRoomLead,
      tookOverRoom(wake),
      endRoomLead,
      roomScope,
    ],
    migrations: [
      ...migrations,
      wakeMigration,
      restartMigration,
      roomLeadMigration,
      projectNotesMigration,
      driversMigration,
    ],
    start: async (ctx) => {
      await hideOwnFolder(ctx, dir());
      // A lead launched before tool switches gets its agent key, so switches reach it.
      await stampLeadProfile(ctx);
      wake.start(ctx);
    },
    stop: () => wake.stop(),
    on: {
      ...wake.on,
      // Its brief lists the running features: a switch renews it in the chat it is in.
      "hub.features": async (_event, ctx) => {
        await stampLeadProfile(ctx, true);
        await stampRoomLeads(ctx);
      },
    },
    agents: async () => [LEAD_AGENT],
  });
}

export default createLeadFeature();
