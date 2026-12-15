// Setting proposals at the verb seam (docs/specs/setting-proposals.md): the
// settings feature beside a stand-in feature with proposable verbs and a
// stand-in sessions feature that records the messages the proposer hears.

import {
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  migrate,
  openDatabase,
  VerbFailure,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { createApp } from "@dev-hub/core/server";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { EXPIRES_MS, MAX_WAITING, type Proposal } from "./contract.ts";
import { createSettingsFeature } from "./manifest.ts";

const P = "proj-1";
const OTHER = "proj-2";
const DAY = 24 * 60 * 60 * 1000;

/** A stand-in feature: settings it keeps in memory, two of them proposable. */
function demoFeature() {
  const modes = new Map<string, string>();
  const commands = new Map<string, string[]>();
  const file = { content: "v1" };
  const calls: string[] = [];
  const pins: string[] = [];
  const Mode = z.enum(["default", "plan", "auto"]);
  const setMode = defineVerb({
    name: "demo.setMode",
    description: "Sets a project's demo permission mode; the person's alone.",
    scope: { project: "projectId" },
    agents: false,
    input: z.object({ projectId: z.string(), mode: Mode }),
    output: z.object({ mode: Mode }),
    proposable: {
      setting: (i) => `demo.mode:${i.projectId}`,
      describe: async (i) => ({
        title: `Demo mode of ${i.projectId}`,
        fields: [
          {
            label: "Mode",
            current: modes.get(i.projectId) ?? "default",
            proposed: i.mode,
            widens: i.mode === "auto",
          },
        ],
      }),
    },
    run: async ({ projectId, mode }) => {
      calls.push(`setMode ${projectId} ${mode}`);
      modes.set(projectId, mode);
      return { mode };
    },
  });
  const setCommand = defineVerb({
    name: "demo.setCommand",
    description: "Sets a project's demo command line; the person's alone.",
    scope: { project: "projectId" },
    risk: "approve",
    input: z.object({
      projectId: z.string(),
      command: z.array(z.string()).min(1),
      expectPin: z.string().optional(),
    }),
    output: z.object({}),
    proposable: {
      setting: (i) => `demo.command:${i.projectId}`,
      withPins: (i, fields) => ({ ...i, expectPin: fields[0]?.pin }),
      describe: async (i) => {
        if (i.command[0] === "/missing")
          throw new VerbFailure("the command /missing can't be read");
        return {
          title: "Demo command",
          fields: [
            {
              label: "Command",
              current: commands.get(i.projectId)?.join(" ") ?? null,
              proposed: i.command.join(" "),
              kind: "command" as const,
              pin: `pin-${file.content}`,
            },
          ],
        };
      },
    },
    run: async ({ projectId, command, expectPin }) => {
      calls.push(`setCommand ${projectId} ${command.join(" ")}`);
      if (expectPin !== undefined) pins.push(expectPin);
      if (command[0] === "boom") throw new VerbFailure("the command can't be set");
      commands.set(projectId, command);
      return {};
    },
  });
  const plain = defineVerb({
    name: "demo.plain",
    description: "A setting that may not be proposed.",
    scope: "free",
    agents: false,
    input: z.object({ value: z.string() }),
    output: z.object({}),
    run: async () => ({}),
  });
  const feature = defineFeature({
    name: "demo",
    description: "A demo feature with settings.",
    verbs: [setMode, setCommand, plain],
  });
  return { feature, modes, commands, file, calls, pins };
}

/** A stand-in sessions feature: titles and the messages each session got. */
function sessionsFeature() {
  const sent: { id: string; text: string; from?: string }[] = [];
  const feature = defineFeature({
    name: "sessions",
    description: "Stand-in sessions for the settings tests.",
    verbs: [
      defineVerb({
        name: "sessions.send",
        description: "Records a message sent to a session.",
        scope: { session: "id" },
        input: z.object({ id: z.string(), text: z.string(), from: z.string().optional() }),
        output: z.object({}),
        run: async (m) => {
          sent.push(m);
          return {};
        },
      }),
      defineVerb({
        name: "sessions.list",
        description: "Lists the stand-in sessions with their titles.",
        scope: "free",
        risk: "read",
        input: z.object({}),
        output: z.object({
          sessions: z.array(z.object({ id: z.string(), title: z.string(), status: z.string() })),
        }),
        run: async () => ({
          sessions: [
            { id: "s-lead", title: "Lead", status: "idle" },
            { id: "s-room", title: "Room lead: cleanup", status: "running" },
            { id: "s-gone", title: "Old session", status: "stopped" },
          ],
        }),
      }),
    ],
  });
  return { feature, sent };
}

async function hub() {
  let now = Date.parse("2026-12-14T09:00:00Z");
  const demo = demoFeature();
  const sessions = sessionsFeature();
  const settings = createSettingsFeature({ now: () => now, sweep: false });
  const features = [demo.feature, sessions.feature, settings];
  const registry = createRegistry(features);
  const db = openDatabase(":memory:");
  migrate(db, features);
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const person = createVerbContext({ registry, db, bus });
  await settings.start!(createVerbContext({ registry, db, bus, feature: "settings" }));
  const agent = (session: string | null = "s-lead") =>
    person.as!("agent", session ? { session } : {});
  const run = <T>(ctx: VerbContext, name: string, input: unknown) =>
    ctx.call!(name, input) as Promise<T>;
  const propose = async (input: Record<string, unknown>, ctx: VerbContext = agent()) =>
    (await run<{ proposal: Proposal }>(ctx, "settings.propose", { projectId: P, ...input }))
      .proposal;
  const modeCall = (mode: string, projectId = P) => ({
    verb: "demo.setMode",
    input: { projectId, mode },
  });
  const approve = async (p: Proposal, over: Record<string, unknown> = {}) =>
    (
      await run<{ proposal: Proposal }>(person, "settings.approve", {
        projectId: p.projectId,
        proposalId: p.id,
        revision: p.revision,
        hash: p.hash,
        ...over,
      })
    ).proposal;
  const get = async (p: Proposal) =>
    (
      await run<{ proposal: Proposal }>(person, "settings.proposal", {
        projectId: p.projectId,
        proposalId: p.id,
      })
    ).proposal;
  return {
    ...demo,
    sent: sessions.sent,
    registry,
    db,
    bus,
    events,
    person,
    agent,
    run,
    propose,
    modeCall,
    approve,
    get,
    advance: (ms: number) => void (now += ms),
    /** Lets messages sent in the background go out. */
    drain: async () => {
      for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
    },
  };
}

describe("settings.propose", () => {
  it("stores a waiting proposal with what each call changes, and changes nothing", async () => {
    const h = await hub();
    const p = await h.propose({ calls: [h.modeCall("auto")], reason: "Cleanup should run alone." });
    expect(p).toMatchObject({
      projectId: P,
      status: "waiting",
      revision: 1,
      reason: "Cleanup should run alone.",
      proposedBy: "agent",
      proposerSession: "s-lead",
      proposerTitle: "Lead",
      calls: [{ verb: "demo.setMode", input: { projectId: P, mode: "auto" } }],
      shown: [
        {
          verb: "demo.setMode",
          title: `Demo mode of ${P}`,
          fields: [
            { label: "Mode", current: "default", proposed: "auto", kind: "text", widens: true },
          ],
        },
      ],
    });
    expect(p.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(Date.parse(p.expiresAt) - Date.parse(p.createdAt)).toBe(EXPIRES_MS);
    expect(h.calls).toEqual([]);
    expect(h.events).toContainEqual({ type: "settings.proposalUpserted", proposal: p });
  });

  it("allows only proposable verbs", async () => {
    const h = await hub();
    const reason = "Because.";
    await expect(
      h.propose({ calls: [{ verb: "demo.plain", input: { value: "x" } }], reason }),
    ).rejects.toThrow(/demo.plain: isn't proposable; settings.proposable lists/);
    await expect(
      h.propose({ calls: [{ verb: "demo.nothing", input: {} }], reason }),
    ).rejects.toThrow(/there is no such verb/);
    // settings.proposable lists exactly the proposable ones, with their schemas.
    const { verbs } = await h.run<{ verbs: { verb: string; input: { properties: object } }[] }>(
      h.agent(),
      "settings.proposable",
      {},
    );
    // Core's own proposable verbs list too; the stand-in's are these.
    const demo = verbs.filter((v) => v.verb.startsWith("demo."));
    expect(demo.map((v) => v.verb)).toEqual(["demo.setMode", "demo.setCommand"]);
    expect(Object.keys(demo[0]!.input.properties)).toEqual(["projectId", "mode"]);
  });

  it("checks each input against its verb's schema when proposed", async () => {
    const h = await hub();
    await expect(h.propose({ calls: [h.modeCall("loose")], reason: "Because." })).rejects.toThrow(
      /demo.setMode: mode:/,
    );
    await expect(
      h.propose({
        calls: [h.modeCall("auto"), { verb: "demo.setCommand", input: { command: [] } }],
        reason: "Because.",
      }),
    ).rejects.toThrow(/call 2 \(demo.setCommand\): command:/);
    // A call its feature can't describe (an unknown item) fails now, too.
    await expect(
      h.propose({
        calls: [{ verb: "demo.setCommand", input: { command: ["/missing"] } }],
        reason: "Because.",
      }),
    ).rejects.toThrow(/the command \/missing can't be read/);
    // Two calls to one setting: the second would be shown against a state the first changes.
    await expect(
      h.propose({ calls: [h.modeCall("auto"), h.modeCall("plan")], reason: "Because." }),
    ).rejects.toThrow(/call 2 \(demo.setMode\): call 1 changes the same setting/);
    expect(h.events.filter((e) => e.type === "settings.proposalUpserted")).toEqual([]);
  });

  it("fills in the proposal's project and refuses a call naming another", async () => {
    const h = await hub();
    const p = await h.propose({
      calls: [{ verb: "demo.setMode", input: { mode: "plan" } }],
      reason: "Plan first.",
    });
    expect(p.calls[0]!.input).toEqual({ projectId: P, mode: "plan" });
    await expect(
      h.propose({ calls: [h.modeCall("plan", OTHER)], reason: "Plan first." }),
    ).rejects.toThrow(/names project proj-2, but the proposal is for proj-1/);
  });

  it("refuses a proposal that would change nothing", async () => {
    const h = await hub();
    await expect(h.propose({ calls: [h.modeCall("default")], reason: "x" })).rejects.toThrow(
      /nothing would change/,
    );
  });

  it(`keeps at most ${MAX_WAITING} waiting per proposing session`, async () => {
    const h = await hub();
    for (let i = 0; i < MAX_WAITING; i++) {
      await h.propose({ calls: [h.modeCall("plan", `p-${i}`)], projectId: `p-${i}`, reason: "x" });
    }
    await expect(
      h.propose({ calls: [h.modeCall("plan", "p-9")], projectId: "p-9", reason: "x" }),
    ).rejects.toThrow(/5 of your proposals wait already/);
    // Another session has its own count; a proposal replacing its own doesn't count twice.
    await h.propose(
      { calls: [h.modeCall("plan", "p-9")], projectId: "p-9", reason: "x" },
      h.agent("s-room"),
    );
    await h.propose({ calls: [h.modeCall("auto", "p-0")], projectId: "p-0", reason: "y" });
  });

  it("supersedes a waiting proposal for the same setting, and tells another session's proposer", async () => {
    const h = await hub();
    const first = await h.propose({ calls: [h.modeCall("plan")], reason: "x" }, h.agent("s-room"));
    const second = await h.propose({ calls: [h.modeCall("auto")], reason: "y" });
    expect(await h.get(first)).toMatchObject({ status: "superseded", supersededBy: second.id });
    expect(h.sent).toEqual([
      expect.objectContaining({
        id: "s-room",
        from: "dev-hub settings",
        text: expect.stringMatching(/replaced by a newer proposal.*Nothing changed/),
      }),
    ]);
    // A proposal for another setting leaves it waiting.
    const third = await h.propose({
      calls: [{ verb: "demo.setCommand", input: { command: ["pnpm", "workspace"] } }],
      reason: "z",
    });
    expect((await h.get(second)).status).toBe("waiting");
    expect(third.status).toBe("waiting");
  });
});

describe("settings.approve", () => {
  it("makes each call as the person, in order, at the revision and hash shown", async () => {
    const h = await hub();
    const p = await h.propose({
      calls: [
        h.modeCall("auto"),
        { verb: "demo.setCommand", input: { command: ["pnpm", "workspace"] } },
      ],
      reason: "Both.",
    });
    const done = await h.approve(p);
    expect(done).toMatchObject({
      status: "approved",
      results: [
        { verb: "demo.setMode", status: "applied" },
        { verb: "demo.setCommand", status: "applied" },
      ],
    });
    expect(h.calls).toEqual([`setMode ${P} auto`, `setCommand ${P} pnpm workspace`]);
    expect(h.sent.at(-1)).toMatchObject({
      id: "s-lead",
      text: expect.stringMatching(/approved your proposal.*2 of 2 call\(s\) applied\./),
    });
    // Once approved it never changes again.
    await expect(h.approve(done)).rejects.toThrow(/approved, not waiting/);
    await expect(
      h.run(h.agent(), "settings.reviseProposal", {
        projectId: P,
        proposalId: p.id,
        reason: "more",
      }),
    ).rejects.toThrow(/approved, not waiting/);
  });

  it("refuses a revision or hash other than the one shown", async () => {
    const h = await hub();
    const p = await h.propose({ calls: [h.modeCall("plan")], reason: "x" });
    const { proposal: r } = await h.run<{ proposal: Proposal }>(
      h.agent(),
      "settings.reviseProposal",
      {
        projectId: P,
        proposalId: p.id,
        calls: [h.modeCall("auto")],
      },
    );
    expect(r.revision).toBe(2);
    expect(r.hash).not.toBe(p.hash);
    expect(r.shown[0]!.fields[0]!.proposed).toBe("auto");
    await expect(h.approve(p)).rejects.toThrow(/revised \(revision 2, you saw 1\)/);
    await expect(h.approve(r, { hash: p.hash })).rejects.toThrow(/changed since it was shown/);
    expect(h.calls).toEqual([]);
    expect((await h.approve(r)).status).toBe("approved");
    expect(h.modes.get(P)).toBe("auto");
  });

  it("refuses when a current value changed since, and shows the new diff", async () => {
    const h = await hub();
    const p = await h.propose({ calls: [h.modeCall("auto")], reason: "x" });
    h.modes.set(P, "plan");
    await expect(h.approve(p)).rejects.toThrow(
      /a current value changed since.*nothing was applied/,
    );
    expect(h.calls).toEqual([]);
    const now = await h.get(p);
    expect(now).toMatchObject({ status: "waiting", revision: 1 });
    expect(now.shown[0]!.fields[0]).toMatchObject({ current: "plan", proposed: "auto" });
    expect(now.hash).not.toBe(p.hash);
    expect(h.events).toContainEqual({ type: "settings.proposalUpserted", proposal: now });
    // The card's new hash approves what it shows now.
    expect((await h.approve(now)).status).toBe("approved");
  });

  it("refuses for good when a command's file changed since (its pin), until its agent revises", async () => {
    const h = await hub();
    const p = await h.propose({
      calls: [{ verb: "demo.setCommand", input: { command: ["/bin/my-workspace"] } }],
      reason: "x",
    });
    expect(p.shown[0]!.fields[0]).toMatchObject({ kind: "command", pin: "pin-v1" });
    h.file.content = "v2";
    await expect(h.approve(p)).rejects.toThrow(/nothing was applied: what it would set changed/);
    const stale = await h.get(p);
    expect(stale).toMatchObject({
      hash: p.hash,
      stale: expect.stringMatching(/agent must revise/),
    });
    expect(stale.shown[0]!.fields[0]!.pin).toBe("pin-v1");
    // A second click doesn't approve the changed file.
    await expect(h.approve(stale)).rejects.toThrow(/can't be approved as it stands/);
    await h.drain();
    expect(h.sent.at(-1)).toMatchObject({
      id: "s-lead",
      text: expect.stringMatching(/can't be approved/),
    });
    expect(h.calls).toEqual([]);
    // Revised with the same calls, the person sees the new pin, and approving pins what they saw.
    const { proposal: r } = await h.run<{ proposal: Proposal }>(
      h.agent(),
      "settings.reviseProposal",
      {
        projectId: P,
        proposalId: p.id,
        reason: "The script changed.",
      },
    );
    expect(r).toMatchObject({ revision: 2, stale: null });
    expect(r.shown[0]!.fields[0]!.pin).toBe("pin-v2");
    expect((await h.approve(r)).status).toBe("approved");
    expect(h.pins).toEqual(["pin-v2"]);
  });

  it("closes as obsolete when every value is already as proposed", async () => {
    const h = await hub();
    const p = await h.propose({ calls: [h.modeCall("auto")], reason: "x" });
    h.modes.set(P, "auto");
    const done = await h.approve(p);
    expect(done).toMatchObject({ status: "obsolete", results: null });
    expect(h.calls).toEqual([]);
  });

  it("keeps a revise racing the approval from changing what was approved", async () => {
    const h = await hub();
    const p = await h.propose({ calls: [h.modeCall("plan")], reason: "x" });
    const approving = h.approve(p);
    const revising = h.run(h.agent(), "settings.reviseProposal", {
      projectId: P,
      proposalId: p.id,
      calls: [h.modeCall("auto")],
    });
    await expect(revising).rejects.toThrow(/approving it right now|not waiting/);
    const done = await approving;
    expect(done).toMatchObject({ status: "approved", revision: 1, hash: p.hash });
    expect(done.calls[0]!.input.mode).toBe("plan");
    expect(h.modes.get(P)).toBe("plan");
  });

  it("refuses a revise onto a setting another waiting proposal changes", async () => {
    const h = await hub();
    const a = await h.propose({ calls: [h.modeCall("plan")], reason: "x" }, h.agent("s-room"));
    const b = await h.propose({
      calls: [{ verb: "demo.setCommand", input: { command: ["pnpm"] } }],
      reason: "y",
    });
    await expect(
      h.run(h.agent(), "settings.reviseProposal", {
        projectId: P,
        proposalId: b.id,
        calls: [h.modeCall("auto")],
      }),
    ).rejects.toThrow(
      new RegExp(`another waiting proposal \\(${a.id}\\) changes the same setting`),
    );
  });

  it("stops at the first failure and reports each call, with no retry", async () => {
    const h = await hub();
    const p = await h.propose({
      calls: [{ verb: "demo.setCommand", input: { command: ["boom"] } }, h.modeCall("auto")],
      reason: "x",
    });
    const done = await h.approve(p);
    expect(done.status).toBe("approved");
    expect(done.results).toEqual([
      { verb: "demo.setCommand", status: "failed", error: "the command can't be set" },
      { verb: "demo.setMode", status: "skipped" },
    ]);
    expect(h.calls).toEqual([`setCommand ${P} boom`]);
    expect(h.sent.at(-1)!.text).toMatch(/0 of 2 call\(s\) applied; demo.setCommand failed/);
  });

  it("is never an agent's: in-session tools, the CLI and devhub mcp are refused", async () => {
    const h = await hub();
    const p = await h.propose({ calls: [h.modeCall("auto")], reason: "x" });
    const ids = { projectId: P, proposalId: p.id };
    for (const ctx of [h.agent(), h.agent(null)]) {
      await expect(
        h.run(ctx, "settings.approve", { ...ids, revision: 1, hash: p.hash }),
      ).rejects.toThrow(/approving is the user's call/);
      await expect(h.run(ctx, "settings.decline", ids)).rejects.toThrow(
        /settings.decline is the user's to call/,
      );
    }
    // The CLI and devhub mcp reach dev-hub over HTTP without the person's token.
    const { app } = createApp({ registry: h.registry, db: h.db, bus: h.bus });
    for (const [name, body] of [
      ["settings.approve", { ...ids, revision: 1, hash: p.hash }],
      ["settings.decline", ids],
    ] as const) {
      const res = await app.request(`/api/verbs/${name}`, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      });
      expect(res.status).toBe(403);
    }
    expect(h.calls).toEqual([]);
    expect((await h.get(p)).status).toBe("waiting");
  });
});

describe("the lifecycle", () => {
  it("declines with the person's reason, sent back to the proposer quoted", async () => {
    const h = await hub();
    const p = await h.propose({ calls: [h.modeCall("auto")], reason: "x" }, h.agent("s-room"));
    const { proposal } = await h.run<{ proposal: Proposal }>(h.person, "settings.decline", {
      projectId: P,
      proposalId: p.id,
      reason: "Not in auto.\nKeep plan.",
    });
    expect(proposal).toMatchObject({
      status: "declined",
      declineReason: "Not in auto.\nKeep plan.",
    });
    expect(h.sent.at(-1)).toMatchObject({
      id: "s-room",
      from: "dev-hub settings",
      text: expect.stringContaining("(the person's words):\n> Not in auto.\n> Keep plan."),
    });
    expect(h.calls).toEqual([]);
    await expect(h.approve(p)).rejects.toThrow(/declined, not waiting/);
  });

  it("expires a waiting proposal after 7 days and tells a live proposer, never resuming one", async () => {
    const h = await hub();
    const p = await h.propose({ calls: [h.modeCall("auto")], reason: "x" });
    const q = await h.propose(
      { calls: [{ verb: "demo.setCommand", input: { command: ["pnpm"] } }], reason: "y" },
      h.agent("s-gone"),
    );
    h.advance(EXPIRES_MS - DAY);
    expect((await h.get(p)).status).toBe("waiting");
    h.advance(DAY);
    // Reads say so at once, without writing.
    expect((await h.get(p)).status).toBe("expired");
    expect(h.events.filter((e) => e.type === "settings.proposalUpserted")).toHaveLength(2);
    await expect(h.approve(p)).rejects.toThrow(/expired, not waiting/);
    await h.drain();
    expect(h.sent.map((m) => m.id)).toEqual(["s-lead"]);
    expect(h.sent[0]!.text).toMatch(/expired.*within 7 days/);
    expect((await h.get(q)).status).toBe("expired");
    expect(h.calls).toEqual([]);
  });

  it("counts the person's own proposals apart from agents outside sessions", async () => {
    const h = await hub();
    for (let i = 0; i < MAX_WAITING; i++) {
      await h.propose(
        { calls: [h.modeCall("plan", `p-${i}`)], projectId: `p-${i}`, reason: "x" },
        h.agent(null),
      );
    }
    const mine = await h.propose(
      { calls: [h.modeCall("plan", "p-9")], projectId: "p-9", reason: "x" },
      h.person,
    );
    expect(mine).toMatchObject({ proposedBy: "user", proposerSession: null });
  });

  it("lets only the proposing session revise or withdraw", async () => {
    const h = await hub();
    const p = await h.propose({ calls: [h.modeCall("auto")], reason: "x" });
    const ids = { projectId: P, proposalId: p.id };
    for (const ctx of [h.agent("s-room"), h.agent(null), h.person]) {
      await expect(h.run(ctx, "settings.reviseProposal", { ...ids, reason: "y" })).rejects.toThrow(
        /only the session that proposed it/,
      );
      await expect(h.run(ctx, "settings.withdrawProposal", ids)).rejects.toThrow(
        /only the session that proposed it/,
      );
    }
    const { proposal } = await h.run<{ proposal: Proposal }>(
      h.agent(),
      "settings.withdrawProposal",
      ids,
    );
    expect(proposal.status).toBe("withdrawn");
  });

  it("lists proposals newest first, by project and status", async () => {
    const h = await hub();
    const a = await h.propose({ calls: [h.modeCall("auto")], reason: "x" });
    h.advance(1000);
    const b = await h.propose({
      calls: [h.modeCall("plan", OTHER)],
      projectId: OTHER,
      reason: "y",
    });
    const list = async (input: object) =>
      (
        await h.run<{ proposals: Proposal[] }>(h.agent(), "settings.proposals", input)
      ).proposals.map((p) => p.id);
    expect(await list({})).toEqual([b.id, a.id]);
    expect(await list({ projectId: P })).toEqual([a.id]);
    expect(await list({ status: "approved" })).toEqual([]);
    await expect(
      h.run(h.agent(), "settings.proposal", { projectId: OTHER, proposalId: a.id }),
    ).rejects.toThrow(/no proposal/);
  });
});
