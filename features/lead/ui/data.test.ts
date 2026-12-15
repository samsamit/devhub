// The sidebar's Lead entry follows its session's status from hub events.

import { describe, expect, it } from "vite-plus/test";
import {
  applyLeadEvent,
  applyNotesEvent,
  applyWakeEvent,
  notesSize,
  wakeNotice,
  type LeadSession,
} from "./data.ts";

const lead: LeadSession = { projectId: "lp", sessionId: "s1", status: "idle" };
const upserted = (
  id: string,
  projectId: string,
  status: string,
  parentId: string | null = null,
) => ({
  type: "sessions.upserted",
  session: { id, projectId, parentId, status },
});

describe("applyLeadEvent", () => {
  it("takes the lead session's new status", () => {
    expect(applyLeadEvent(lead, upserted("s1", "lp", "waiting"))).toEqual({
      ...lead,
      status: "waiting",
      unread: false,
    });
    expect(applyLeadEvent(lead, upserted("s1", "lp", "idle"))).toBe(lead);
  });

  it("takes the lead replying while the person looked elsewhere, and reading it (T-56)", () => {
    const replied = {
      type: "sessions.upserted",
      session: { ...upserted("s1", "lp", "idle").session, unread: true },
    };
    const unread = applyLeadEvent(lead, replied);
    expect(unread).toEqual({ ...lead, unread: true });
    expect(applyLeadEvent(unread as LeadSession, upserted("s1", "lp", "idle"))).toEqual({
      ...lead,
      unread: false,
    });
  });

  it("ignores other projects' sessions and subsessions", () => {
    expect(applyLeadEvent(lead, upserted("s2", "p1", "running"))).toBe(lead);
    expect(applyLeadEvent(lead, upserted("s3", "lp", "running", "s1"))).toBe(lead);
  });

  it("asks again when the lead gets a new session or loses its own", () => {
    expect(applyLeadEvent(lead, upserted("s9", "lp", "starting"))).toBe("reload");
    expect(applyLeadEvent(lead, { type: "sessions.removed", id: "s1" } as { type: string })).toBe(
      "reload",
    );
    expect(applyLeadEvent(null, upserted("s9", "lp", "starting"))).toBe("reload");
    // A fresh lead starts idle, with an empty chat and no turn.
    expect(applyLeadEvent(null, upserted("s9", "lp", "idle"))).toBe("reload");
    expect(applyLeadEvent(lead, upserted("s9", "lp", "idle"))).toBe("reload");
    expect(applyLeadEvent(null, upserted("s2", "p1", "running"))).toBeNull();
  });
});

describe("applyNotesEvent", () => {
  const notes = { text: "- old", at: "2026-11-23T10:00:00.000Z", by: "user" as const };

  it("takes the text, date and author lead.notesChanged carries", () => {
    const event = {
      type: "lead.notesChanged",
      text: "- new",
      at: "2026-11-24T10:00:00.000Z",
      by: "lead",
    };
    expect(applyNotesEvent(notes, event)).toEqual({ text: "- new", at: event.at, by: "lead" });
  });

  it("keeps the same object for other events and for the same notes", () => {
    expect(applyNotesEvent(notes, { type: "sessions.upserted" })).toBe(notes);
    expect(applyNotesEvent(notes, { type: "lead.notesChanged", ...notes })).toBe(notes);
  });

  it("takes a project's lead.projectNotesChanged only for that project, never for the general notes", () => {
    const event = {
      type: "lead.projectNotesChanged",
      projectId: "p1",
      text: "- p1",
      at: "2026-11-24T10:00:00.000Z",
      by: "lead",
    };
    expect(applyNotesEvent(notes, event, "p1")).toEqual({ text: "- p1", at: event.at, by: "lead" });
    expect(applyNotesEvent(notes, event, "p2")).toBe(notes);
    expect(applyNotesEvent(notes, event)).toBe(notes);
    expect(applyNotesEvent(notes, { ...event, type: "lead.notesChanged" }, "p1")).toBe(notes);
  });
});

describe("notesSize", () => {
  it("counts lines and bytes against the cap of 200 lines and 25 KB", () => {
    expect(notesSize("")).toEqual({ lines: 0, bytes: 0, over: false });
    expect(notesSize("a\nb")).toEqual({ lines: 2, bytes: 3, over: false });
    expect(notesSize(Array(201).fill("x").join("\n")).over).toBe(true);
    expect(notesSize("é".repeat(13 * 1024)).over).toBe(true);
  });
});

describe("applyWakeEvent", () => {
  const wake = { on: true, count: 2, pauseAfter: 20, paused: false, held: 0 };
  it("takes lead.wakeChanged and keeps the same object for anything else or no change", () => {
    const paused = {
      type: "lead.wakeChanged",
      on: true,
      count: 20,
      pauseAfter: 20,
      paused: true,
      held: 3,
    };
    expect(applyWakeEvent(wake, paused)).toEqual({
      on: true,
      count: 20,
      pauseAfter: 20,
      paused: true,
      held: 3,
    });
    expect(applyWakeEvent(wake, { type: "lead.notesChanged" })).toBe(wake);
    expect(applyWakeEvent(wake, { type: "lead.wakeChanged", ...wake })).toBe(wake);
    // Before the first load answered, the event alone gives the state.
    expect(applyWakeEvent(undefined, paused)).toMatchObject({ paused: true, held: 3 });
  });
});

describe("wakeNotice", () => {
  const wake = { on: true, count: 2, pauseAfter: 20, paused: false, held: 0 };
  const paused = { ...wake, count: 20, paused: true };
  it("says once that wakes are paused, with what waits, whatever the chat's status", () => {
    expect(wakeNotice("idle", paused)).toMatchObject({
      text: "Wakes paused after 20 without you",
      action: "Resume",
    });
    expect(wakeNotice("running", { ...paused, held: 3 })?.text).toBe(
      "Wakes paused after 20 without you · 3 waiting",
    );
    expect(wakeNotice("error", { ...paused, held: 3 })?.action).toBe("Resume");
  });
  it("says reports are held because the chat failed, and offers to send them", () => {
    expect(wakeNotice("error", { ...wake, held: 1 })).toMatchObject({
      text: "Chat failed · 1 report held",
      action: "Send now",
    });
    expect(wakeNotice("error", { ...wake, held: 2 })?.text).toBe("Chat failed · 2 reports held");
    expect(wakeNotice("error", { ...wake, held: 2 })?.hint).toMatch(/next report/);
  });
  it("shows nothing when no report is held by a failure, or wakes are off", () => {
    expect(wakeNotice("error", wake)).toBeNull();
    expect(wakeNotice("idle", { ...wake, held: 2 })).toBeNull();
    expect(wakeNotice("error", { ...wake, on: false, held: 2 })).toBeNull();
    expect(wakeNotice("idle", { ...paused, on: false })).toBeNull();
    expect(wakeNotice(undefined, undefined)).toBeNull();
  });
});
