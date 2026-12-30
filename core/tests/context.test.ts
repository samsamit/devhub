import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  agentAnswer,
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  VerbFailure,
} from "../index.ts";

const double = defineVerb({
  name: "demo.double",
  description: "Doubles a number; used to check verb-to-verb calls.",
  input: z.object({ n: z.number() }),
  output: z.object({ n: z.number() }),
  run: async ({ n }) => ({ n: n * 2 }),
});
const quadruple = defineVerb({
  name: "demo.quadruple",
  description: "Doubles twice by calling demo.double through ctx.call.",
  input: z.object({ n: z.number() }),
  output: z.object({ n: z.number() }),
  run: async ({ n }, ctx) => {
    const once = (await ctx.call!("demo.double", { n })) as { n: number };
    return (await ctx.call!("demo.double", once)) as { n: number };
  },
});

const grant = defineVerb({
  name: "demo.grant",
  description: "Grants something only a person may.",
  risk: "approve",
  input: z.object({}),
  output: z.object({}),
  run: async () => ({}),
});
const who = defineVerb({
  name: "demo.who",
  description: "Says who called and from which session.",
  input: z.object({}),
  output: z.object({ caller: z.string(), session: z.string().nullable() }),
  run: async (_, ctx) => ({ caller: ctx.caller ?? "user", session: ctx.session ?? null }),
});
const whoVia = defineVerb({
  name: "demo.whoVia",
  description: "Asks demo.who through ctx.call.",
  input: z.object({}),
  output: z.object({ caller: z.string(), session: z.string().nullable() }),
  run: async (_, ctx) => (await ctx.call!("demo.who", {})) as never,
});
const mine = defineVerb({
  name: "demo.mine",
  description: "Something only the user does.",
  agents: false,
  input: z.object({}),
  output: z.object({}),
  run: async () => ({}),
});

function context() {
  const registry = createRegistry([
    defineFeature({
      name: "demo",
      description: "A demo.",
      verbs: [double, quadruple, grant, mine, who, whoVia],
    }),
  ]);
  return createVerbContext({ registry, db: openDatabase(":memory:"), bus: createEventBus() });
}

describe("ctx.call", () => {
  it("runs another verb with the same context", async () => {
    expect(await quadruple.run({ n: 3 }, context())).toEqual({ n: 12 });
  });

  it("parses the input with the called verb's schema", async () => {
    await expect(context().call!("demo.double", { n: "3" })).rejects.toThrow();
  });

  it("refuses an agent approve and `agents: false` verbs, as the server does", async () => {
    const agent = context().as!("agent");
    await expect(agent.call!("demo.grant", {})).rejects.toThrow(/approving is the user's call/);
    await expect(agent.call!("demo.mine", {})).rejects.toThrow(/demo.mine is the user's to call/);
    expect(await agent.call!("demo.double", { n: 1 })).toEqual({ n: 2 });
    expect(await context().call!("demo.mine", {})).toEqual({});
  });

  it("carries the calling session from as() through ctx.call, and drops it when not given", async () => {
    const ctx = context();
    expect(ctx.session).toBeUndefined();
    const inSession = ctx.as!("agent", { session: "s1" });
    expect(await inSession.call!("demo.whoVia", {})).toEqual({ caller: "agent", session: "s1" });
    expect(await inSession.as!("user").call!("demo.who", {})).toEqual({
      caller: "user",
      session: null,
    });
    expect(await ctx.as!("agent").call!("demo.who", {})).toEqual({
      caller: "agent",
      session: null,
    });
  });

  it("fails with VerbFailure for an unknown verb", async () => {
    await expect(context().call!("demo.nope", {})).rejects.toBeInstanceOf(VerbFailure);
  });
});

// ADR 0004: a verb may know which feature's own context called it, which no transport can say.
describe("ctx.from", () => {
  const from = defineVerb({
    name: "demo.from",
    description: "Says which feature called.",
    input: z.object({}),
    output: z.object({ from: z.string().nullable() }),
    run: async (_, ctx) => ({ from: ctx.from ?? null }),
  });
  const fromVia = defineVerb({
    name: "demo.fromVia",
    description: "Asks demo.from through ctx.call.",
    input: z.object({}),
    output: z.object({ from: z.string().nullable() }),
    run: async (_, ctx) => (await ctx.call!("demo.from", {})) as never,
  });
  const deps = () => ({
    registry: createRegistry([
      defineFeature({ name: "demo", description: "A demo.", verbs: [from, fromVia] }),
    ]),
    db: openDatabase(":memory:"),
    bus: createEventBus(),
  });

  it("names the feature whose own context made the call, for that call only", async () => {
    const own = createVerbContext({ ...deps(), feature: "gh" });
    expect(own.from).toBeUndefined();
    expect(await own.call!("demo.from", {})).toEqual({ from: "gh" });
    // What the called verb calls in turn is its own doing, not the feature's.
    expect(await own.call!("demo.fromVia", {})).toEqual({ from: null });
    expect(await own.as!("user").call!("demo.from", {})).toEqual({ from: null });
    expect(await own.as!("agent").call!("demo.from", {})).toEqual({ from: null });
  });

  it("is never set for a context without a feature (every transport's)", async () => {
    const ctx = createVerbContext(deps());
    expect(await ctx.call!("demo.from", {})).toEqual({ from: null });
    expect(await ctx.as!("agent", { session: "s1" }).call!("demo.from", {})).toEqual({
      from: null,
    });
  });
});

describe("agentAnswer", () => {
  it("gives the whole output when the verb's agentReply throws: the verb already ran", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const verb = defineVerb({
      name: "demo.save",
      description: "Saves; its agent reply is broken. Agents get back nothing useful.",
      input: z.object({}),
      output: z.object({ id: z.string() }),
      agentReply: () => {
        throw new Error("broken");
      },
      run: async () => ({ id: "x" }),
    });
    expect(agentAnswer(verb, { id: "x" }, {})).toEqual({ id: "x" });
  });
});
