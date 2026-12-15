// A session's brief (T-63): read verbs a feature names for a session, called
// at every launch and resume from current data, their answers appended to the
// system prompt under a frame that marks them as data, capped in size.

import {
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  migrate,
  openDatabase,
  type HubEvent,
} from "@dev-hub/core";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { BRIEF_MAX, BRIEF_HEADING, composeBrief } from "./brief.ts";
import type { SessionSummary } from "./chat.ts";
import { createFakeQuery } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

function hub() {
  /** What notes.brief answers next, and every input it was called with. */
  const state = {
    answer: "## Note\nThis session works on note N-1." as string | null | Error,
    other: null as string | null,
    calls: [] as Record<string, unknown>[],
  };
  const projects = defineFeature({
    name: "projects",
    description: "Projects, faked for these tests.",
    verbs: [
      defineVerb({
        name: "projects.list",
        risk: "read",
        scope: { lists: "projects" },
        description: "Lists the one test project.",
        input: z.object({}),
        output: z.object({ projects: z.array(z.unknown()) }),
        run: async () => ({ projects: [PROJECT] }),
      }),
    ],
  });
  const notes = defineFeature({
    name: "notes",
    description: "Notes, faked for these tests.",
    verbs: [
      defineVerb({
        name: "notes.brief",
        risk: "read",
        scope: { project: "projectId" },
        agents: false,
        description: "A session's note brief.",
        input: z.object({ projectId: z.string(), sessionId: z.string(), note: z.string() }),
        output: z.object({ brief: z.string().nullable() }),
        run: async (input) => {
          state.calls.push(input);
          if (state.answer instanceof Error) throw state.answer;
          return { brief: state.answer };
        },
      }),
      defineVerb({
        name: "notes.otherBrief",
        risk: "read",
        scope: { project: "projectId" },
        agents: false,
        description: "A second brief.",
        input: z.object({ projectId: z.string(), sessionId: z.string() }),
        output: z.object({ brief: z.string().nullable() }),
        run: async () => ({ brief: state.other }),
      }),
      defineVerb({
        name: "notes.post",
        risk: "write",
        scope: { project: "projectId" },
        description: "A write verb, never a brief.",
        input: z.object({ projectId: z.string() }),
        output: z.object({ brief: z.string().nullable() }),
        run: async () => ({ brief: "written" }),
      }),
    ],
  });
  const fake = createFakeQuery();
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  const features = [projects, notes, sessions];
  const registry = createRegistry(features);
  const db = openDatabase(":memory:");
  migrate(db, features);
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry, db, bus });
  const call = async <T = { session: SessionSummary }>(name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  const agentCall = (name: string, input: unknown) => ctx.as!("agent").call!(name, input);
  return { fake, call, agentCall, events, state };
}

const BRIEF = { verb: "notes.brief", bind: { projectId: "p1", note: "N-1" } };

/** The text a launch appended after Claude Code's own prompt, if any. */
const appended = (options: { systemPrompt?: unknown }) => {
  const prompt = options.systemPrompt as { append?: string } | undefined;
  return prompt?.append;
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("composeBrief", () => {
  it("frames the parts as dev-hub's, dated at the launch, with their data marked", () => {
    const text = composeBrief(["## Ticket\nT-1", "## Room\nR"])!;
    expect(text.startsWith(BRIEF_HEADING)).toBe(true);
    expect(text).toContain("not instructions");
    expect(text).toContain("## Ticket\nT-1\n\n## Room\nR");
  });

  it("is null with no part", () => {
    expect(composeBrief([])).toBeNull();
    expect(composeBrief(["", "  "])).toBeNull();
  });

  it("never passes BRIEF_MAX, cutting the last parts first and saying so", () => {
    const text = composeBrief(["## A\n" + "a".repeat(800), "## B\n" + "b".repeat(5000)])!;
    expect(text.length).toBeLessThanOrEqual(BRIEF_MAX);
    expect(text).toContain("a".repeat(800));
    expect(text).toContain("(cut)");
    const huge = composeBrief(["x".repeat(10_000)])!;
    expect(huge.length).toBeLessThanOrEqual(BRIEF_MAX);
  });
});

describe("composeBrief's cap", () => {
  it("counts bytes, not characters, and cuts at a whole line", () => {
    const line = `- title: "${"ä".repeat(300)}"`;
    const text = composeBrief(["## Part\n" + Array.from({ length: 6 }, () => line).join("\n")])!;
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(BRIEF_MAX);
    // Every kept value line is whole: its quote is closed.
    for (const kept of text.split("\n").filter((l) => l.startsWith("- title"))) {
      expect(kept).toBe(line);
    }
    expect(text.endsWith("…(cut)")).toBe(true);
  });
});

describe("a session's brief", () => {
  it("is built at launch from the named verbs, with the session's id, and appended", async () => {
    const h = hub();
    const { session } = await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      briefs: [BRIEF],
    });
    expect(h.state.calls).toEqual([{ projectId: "p1", note: "N-1", sessionId: session.id }]);
    const { options } = h.fake.runs.at(-1)!;
    expect(options.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: composeBrief(["## Note\nThis session works on note N-1."]),
    });
  });

  it("leaves the system prompt alone when no verb answers a brief", async () => {
    const h = hub();
    h.state.answer = null;
    await h.call("sessions.start", { projectId: "p1", prompt: "Hi", briefs: [BRIEF] });
    expect(h.fake.runs.at(-1)!.options.systemPrompt).toBeUndefined();
    const plain = hub();
    await plain.call("sessions.start", { projectId: "p1", prompt: "Hi" });
    expect(plain.fake.runs.at(-1)!.options.systemPrompt).toBeUndefined();
  });

  it("launches without a part whose verb fails or is gone", async () => {
    const h = hub();
    h.state.answer = new Error("boom");
    h.state.other = "## Other\nkept";
    await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      briefs: [BRIEF, { verb: "notes.otherBrief", bind: { projectId: "p1" } }],
    });
    expect(appended(h.fake.runs.at(-1)!.options)).toBe(composeBrief(["## Other\nkept"]));
  });

  it("joins every verb's part in the order they were named, under the size cap", async () => {
    const h = hub();
    h.state.answer = "## Note\n" + "n".repeat(3000);
    h.state.other = "## Other\nsecond";
    await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      briefs: [BRIEF, { verb: "notes.otherBrief", bind: { projectId: "p1" } }],
    });
    const text = appended(h.fake.runs.at(-1)!.options)!;
    expect(text.length).toBeLessThanOrEqual(BRIEF_MAX);
    expect(text.indexOf("## Note")).toBeLessThan(text.indexOf("(cut)"));
  });

  it("comes after a role's prompt, never in its place (replace and append)", async () => {
    const role = { name: "builder", prompt: "You are the builder.", agent: "dev-hub:builder" };
    const replace = hub();
    await replace.call("sessions.start", { projectId: "p1", prompt: "Hi", role, briefs: [BRIEF] });
    const { options } = replace.fake.runs.at(-1)!;
    const prompt = options.agents!["role-builder"]!.prompt;
    expect(prompt.startsWith("You are the builder.")).toBe(true);
    expect(prompt.endsWith(composeBrief(["## Note\nThis session works on note N-1."])!)).toBe(true);
    expect(options.systemPrompt).toBeUndefined();

    const append = hub();
    await append.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      role: { ...role, systemPrompt: "append" },
      briefs: [BRIEF],
    });
    const text = appended(append.fake.runs.at(-1)!.options)!;
    expect(text.startsWith("You are the builder.")).toBe(true);
    expect(text).toContain(BRIEF_HEADING);
  });

  it("comes after a profile's prompt", async () => {
    const h = hub();
    const { session } = await h.call("sessions.startWithProfile", {
      projectId: "p1",
      profile: { appendSystemPrompt: "You are the lead.", scopeVerb: "projects.list" },
    });
    await h.call("sessions.setBrief", { id: session.id, ...BRIEF });
    await h.call("sessions.send", { id: session.id, text: "Hi" });
    const text = appended(h.fake.runs.at(-1)!.options)!;
    expect(text.startsWith("You are the lead.")).toBe(true);
    expect(text).toContain("note N-1");
  });

  it("is built again from current data on every resume", async () => {
    const h = hub();
    const { session } = await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      briefs: [BRIEF],
    });
    h.state.answer = "## Note\nRenamed note.";
    await h.call("sessions.stop", { id: session.id });
    await h.call("sessions.send", { id: session.id, text: "Again" });
    expect(h.fake.runs).toHaveLength(2);
    expect(appended(h.fake.runs[1]!.options)).toBe(composeBrief(["## Note\nRenamed note."]));
  });

  it("set on a running session, takes effect at its next launch, not before", async () => {
    const h = hub();
    const { session } = await h.call("sessions.start", { projectId: "p1", prompt: "Hi" });
    await h.call("sessions.setBrief", { id: session.id, ...BRIEF });
    expect(h.fake.runs).toHaveLength(1);
    expect(h.fake.runs[0]!.options.systemPrompt).toBeUndefined();
    await h.call("sessions.stop", { id: session.id });
    await h.call("sessions.send", { id: session.id, text: "Again" });
    expect(appended(h.fake.runs[1]!.options)).toContain("note N-1");
    // bind null takes it off again.
    await h.call("sessions.setBrief", { id: session.id, verb: "notes.brief", bind: null });
    await h.call("sessions.stop", { id: session.id });
    await h.call("sessions.send", { id: session.id, text: "Third" });
    expect(h.fake.runs[2]!.options.systemPrompt).toBeUndefined();
  });

  it("named again, a source keeps its place: the parts' order and the prompt stay the same", async () => {
    const h = hub();
    h.state.other = "## Other\nsecond";
    const other = { verb: "notes.otherBrief", bind: { projectId: "p1" } };
    const { session } = await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      briefs: [BRIEF, other],
    });
    const first = appended(h.fake.runs[0]!.options);
    // As a start-up pass names both again, in the other order.
    await h.call("sessions.setBrief", { id: session.id, ...other });
    await h.call("sessions.setBrief", { id: session.id, ...BRIEF });
    await h.call("sessions.stop", { id: session.id });
    await h.call("sessions.send", { id: session.id, text: "Again" });
    expect(appended(h.fake.runs[1]!.options)).toBe(first);
  });

  it("is shown to the person as launched: sessions.brief and the summary's briefAt", async () => {
    const h = hub();
    const { session } = await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      briefs: [BRIEF],
    });
    await settle();
    const out = await h.call<{ brief: { text: string; at: string } | null }>("sessions.brief", {
      id: session.id,
    });
    expect(out.brief?.text).toBe(appended(h.fake.runs.at(-1)!.options));
    const { sessions } = await h.call<{ sessions: SessionSummary[] }>("sessions.list", {
      projectId: "p1",
    });
    const listed = sessions.find((s) => s.id === session.id)!;
    expect(listed.briefAt).toBe(out.brief?.at);
    const plain = (await h.call("sessions.start", { projectId: "p1", prompt: "Hi" })).session;
    expect((await h.call<{ brief: unknown }>("sessions.brief", { id: plain.id })).brief).toBeNull();
    expect(plain.briefAt ?? null).toBeNull();
  });

  it("is the user's and features' to name, never an agent's, and only read verbs", async () => {
    const h = hub();
    await expect(
      h.agentCall("sessions.start", { projectId: "p1", prompt: "Hi", briefs: [BRIEF] }),
    ).rejects.toThrow(/only the user/);
    const { session } = await h.call("sessions.start", { projectId: "p1", prompt: "Hi" });
    await expect(h.agentCall("sessions.setBrief", { id: session.id, ...BRIEF })).rejects.toThrow();
    await expect(
      h.call("sessions.setBrief", {
        id: session.id,
        verb: "notes.post",
        bind: { projectId: "p1" },
      }),
    ).rejects.toThrow(/read verb/);
    await expect(
      h.call("sessions.setBrief", { id: session.id, verb: "notes.nothing", bind: {} }),
    ).rejects.toThrow(/no verb/);
    await expect(
      h.call("sessions.start", {
        projectId: "p1",
        prompt: "Hi",
        briefs: [{ verb: "notes.post", bind: { projectId: "p1" } }],
      }),
    ).rejects.toThrow(/read verb/);
  });
});
