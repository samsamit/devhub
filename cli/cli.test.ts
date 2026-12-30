import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createFeatureSwitches,
  createRegistry,
  defineFeature,
  defineVerb,
  openDatabase,
  VerbFailure,
} from "@dev-hub/core";
import { createApp } from "@dev-hub/core/server";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { inputFromFlags, parseArgs } from "./args.ts";
import { createHubClient, hubUrl, type Fetch } from "./client.ts";
import { createMcpServer } from "./mcp.ts";
import { run } from "./run.ts";

const demo = defineFeature({
  name: "demo",
  description: "A demo feature for the CLI tests.",
  verbs: [
    defineVerb({
      name: "demo.echo",
      risk: "read",
      description: "Echoes its input back. Reads only.",
      input: z.object({
        id: z.string().describe("Any id."),
        count: z.number().optional().describe("A number."),
      }),
      output: z.object({ id: z.string(), count: z.number().optional() }),
      run: async (input) => input,
    }),
    defineVerb({
      name: "demo.refuse",
      risk: "write",
      description: "Always refuses, as a verb does when the caller can act on it.",
      input: z.object({}),
      output: z.object({}),
      run: async () => {
        throw new VerbFailure("not today");
      },
    }),
    defineVerb({
      name: "demo.approve",
      risk: "approve",
      description: "Grants what only a person may grant.",
      input: z.object({}),
      output: z.object({ granted: z.boolean() }),
      run: async () => ({ granted: true }),
    }),
    defineVerb({
      name: "demo.mine",
      risk: "write",
      agents: false,
      description: "Something only the user does, though it approves nothing.",
      input: z.object({}),
      output: z.object({ done: z.boolean() }),
      run: async () => ({ done: true }),
    }),
    defineVerb({
      name: "demo.setKey",
      risk: "write",
      secret: ["key"],
      description: "Takes a key the person gives and says only that it is held.",
      input: z.object({ key: z.string().min(1).describe("The key.") }),
      output: z.object({ held: z.boolean(), length: z.number() }),
      run: async ({ key }) => ({ held: true, length: key.length }),
    }),
    defineVerb({
      name: "demo.save",
      risk: "write",
      description: "Saves a text. Agents get back its id and length.",
      input: z.object({ text: z.string().describe("The text.") }),
      output: z.object({ id: z.string(), text: z.string() }),
      agentReply: ({ id }, { text }) => ({ id, chars: text.length }),
      run: async ({ text }) => ({ id: "t1", text }),
    }),
    defineVerb({
      name: "demo.whoami",
      risk: "read",
      description: "Says who called, and the calling session if any. Reads only.",
      input: z.object({}),
      // `session` shows only when set: the answers below, without it, show the CLI and
      // `devhub mcp` leave ctx.session unset (only in-session tools set it).
      output: z.object({ caller: z.string(), session: z.string().optional() }),
      run: async (_, ctx) => ({
        caller: ctx.caller ?? "unset",
        ...(ctx.session ? { session: ctx.session } : {}),
      }),
    }),
  ],
});

function hub() {
  const bus = createEventBus();
  const { app } = createApp({
    registry: createRegistry([demo]),
    db: openDatabase(":memory:"),
    bus,
  });
  const fetch: Fetch = async (url, init) => app.request(url, init);
  return { fetch, bus };
}

async function cli(argv: string[], fetch: Fetch = hub().fetch, stdin = "") {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, {
    env: { DEV_HUB_PORT: "5999" },
    fetch,
    stdin: async () => stdin,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("arguments", () => {
  it("reads the input as JSON or as flags", () => {
    expect(parseArgs(["demo.echo", '{"id":"a"}'])).toEqual({
      cmd: "call",
      verb: "demo.echo",
      input: { json: { id: "a" } },
      pretty: false,
    });
    expect(parseArgs(["demo.echo", "--id", "a", "--count=2", "--flag", "--pretty"])).toEqual({
      cmd: "call",
      verb: "demo.echo",
      input: { flags: { id: "a", count: "2", flag: true } },
      pretty: true,
    });
    expect(() => parseArgs(["demo.echo", "{nope"])).toThrow(/not JSON/);
    expect(() => parseArgs(["demo.echo", "{}", "--id", "a"])).toThrow(/not both/);
  });

  it("types flags by the schema: a string stays a string", () => {
    const schema = { properties: { id: { type: "string" }, count: { type: "number" } } };
    expect(inputFromFlags({ id: "123", count: "4", tags: '["x"]' }, schema)).toEqual({
      id: "123",
      count: 4,
      tags: ["x"],
    });
  });

  it("finds the server from DEV_HUB_URL, else DEV_HUB_PORT, else 5280", () => {
    expect(hubUrl({})).toBe("http://127.0.0.1:5280");
    expect(hubUrl({ DEV_HUB_PORT: "5481" })).toBe("http://127.0.0.1:5481");
    expect(hubUrl({ DEV_HUB_URL: "http://localhost:9/", DEV_HUB_PORT: "1" })).toBe(
      "http://localhost:9",
    );
  });
});

describe("devhub", () => {
  it("lists verbs with their risk, approve included", async () => {
    const { code, out } = await cli(["verbs"]);
    expect(code).toBe(0);
    expect(out).toMatch(/demo\.echo\s+read\s+Echoes its input back\./);
    expect(out).toMatch(/demo\.approve\s+approve/);
    expect(out).toMatch(/hub\.openView\s+write/);
  });

  it("shows a verb's input", async () => {
    const { code, out } = await cli(["help", "demo.echo"]);
    expect(code).toBe(0);
    expect(out).toContain("--id <string>  (required)");
    expect(out).toContain("--count <number>  (optional)");
    expect((await cli(["help", "demo.nope"])).code).toBe(1);
  });

  it("calls a verb and prints its output; exit 0", async () => {
    const json = await cli(["demo.echo", "--id", "007", "--count", "3"]);
    expect(json).toMatchObject({ code: 0 });
    expect(JSON.parse(json.out)).toEqual({ id: "007", count: 3 });
    expect(await cli(["demo.echo", '{"id":"x"}', "--pretty"])).toMatchObject({
      code: 0,
      out: "id: x",
    });
  });

  it("exits 2 when the verb refuses, 1 for anything else", async () => {
    expect(await cli(["demo.refuse", "{}"])).toMatchObject({
      code: 2,
      err: "devhub: demo.refuse: not today",
    });
    expect((await cli(["demo.echo", "{}"])).code).toBe(1); // invalid input: 400
    expect((await cli(["demo.nope", "{}"])).code).toBe(1); // no such verb: 404
    expect((await cli(["demo.echo", "{nope"])).code).toBe(1); // usage
    const down: Fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    const unreachable = await cli(["verbs"], down);
    expect(unreachable.code).toBe(1);
    expect(unreachable.err).toContain("not reachable at http://127.0.0.1:5999");
  });
});

describe("devhub and a verb with a secret input", () => {
  const KEY = "lin_api_s3cr3t";

  it("takes the input on stdin (`-`)", async () => {
    const echo = await cli(["demo.echo", "-", "--pretty"], undefined, '{"id":"x"}\n');
    expect(echo).toMatchObject({ code: 0, out: "id: x" });
    expect((await cli(["demo.echo", "-"], undefined, "{nope")).code).toBe(1);
    expect(parseArgs(["demo.echo", "-"])).toMatchObject({ input: { stdin: true } });
    expect(() => parseArgs(["demo.echo", "-", "--id", "a"])).toThrow(/not both/);
  });

  it("refuses it however it's given, without sending or repeating the secret", async () => {
    let posted = false;
    const { fetch } = hub();
    const watch: Fetch = async (url, init) => {
      if (init?.method === "POST") posted = true;
      return fetch(url, init);
    };
    for (const [argv, stdin] of [
      [["demo.setKey", "--key", KEY], ""],
      [["demo.setKey", JSON.stringify({ key: KEY })], ""],
      [["demo.setKey", "-"], JSON.stringify({ key: KEY })],
      [["demo.setKey", KEY], ""],
      [["demo.setKey", "{}", KEY], ""],
    ] as const) {
      const refused = await cli([...argv], watch, stdin);
      expect(refused.code).toBe(1);
      expect(refused.err + refused.out).not.toContain(KEY);
    }
    expect(posted).toBe(false);
  });

  it("says so in the verb's help and lists the field as secret", async () => {
    const help = await cli(["help", "demo.setKey"]);
    expect(help.out).toContain("--key <string>  (required, secret)");
    expect(help.out).toContain("Only the person calls it, in the dev-hub UI");
    const listed = JSON.parse((await cli(["verbs", "--json"])).out) as {
      name: string;
      secret: string[];
      agents: boolean;
    }[];
    expect(listed.find((v) => v.name === "demo.setKey")).toMatchObject({
      secret: ["key"],
      agents: false,
    });
  });
});

describe("devhub mcp", () => {
  async function connect() {
    const { fetch, bus } = hub();
    const server = createMcpServer(createHubClient("http://127.0.0.1:5999", fetch));
    const client = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return { client, bus };
  }

  it("lists verbs as tools, never an approve or `agents: false` verb", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "demo_echo",
      "demo_refuse",
      "demo_save",
      "demo_whoami",
      "hub_appearance",
      "hub_appearanceHistory",
      "hub_customisations",
      "hub_customise",
      "hub_features",
      "hub_openView",
      "hub_setAppearance",
      "hub_undoAppearance",
    ]);
    const echo = tools.find((t) => t.name === "demo_echo");
    expect(echo?.description).toBe("Echoes its input back. Reads only.");
    expect(echo?.inputSchema).toMatchObject({ type: "object", required: ["id"] });
    await client.close();
  });

  it("calls through to the verb, and refuses an approve verb by name", async () => {
    const { client, bus } = await connect();
    const seen: unknown[] = [];
    bus.subscribe((e) => seen.push(e));
    const echo = await client.callTool({ name: "demo_echo", arguments: { id: "a" } });
    expect(echo.content).toEqual([{ type: "text", text: '{"id":"a"}' }]);
    const refused = await client.callTool({ name: "demo_refuse", arguments: {} });
    expect(refused).toMatchObject({ isError: true, content: [{ text: "not today" }] });
    const approve = await client.callTool({ name: "demo_approve", arguments: {} });
    expect(approve).toMatchObject({ isError: true });
    const mine = await client.callTool({ name: "demo_mine", arguments: {} });
    expect(mine).toMatchObject({ isError: true });
    // A verb with a secret input is no tool (the list above), and a call by name sends nothing.
    const key = await client.callTool({ name: "demo_setKey", arguments: { key: "s3cr3t-key" } });
    expect(key).toMatchObject({
      isError: true,
      content: [{ text: 'no dev-hub tool "demo_setKey"' }],
    });
    await client.callTool({ name: "hub_openView", arguments: { kind: "session", params: {} } });
    expect(seen).toEqual([{ type: "hub.openView", kind: "session", params: {}, pane: "right" }]);
    await client.close();
  });

  it("answers with the verb's agent reply, where the CLI prints the whole output", async () => {
    const { client } = await connect();
    const saved = await client.callTool({ name: "demo_save", arguments: { text: "hello" } });
    expect(saved.content).toEqual([{ type: "text", text: '{"id":"t1","chars":5}' }]);
    await client.close();
    const { out } = await cli(["demo.save", "--text", "hello"]);
    expect(JSON.parse(out)).toEqual({ id: "t1", text: "hello" });
  });

  it("calls as an agent, so a view asked for the center opens on the right", async () => {
    const { client, bus } = await connect();
    const seen: unknown[] = [];
    bus.subscribe((e) => seen.push(e));
    const who = await client.callTool({ name: "demo_whoami", arguments: {} });
    expect(who.content).toEqual([{ type: "text", text: '{"caller":"agent"}' }]);
    const view = { kind: "session", params: {}, pane: "center" };
    await client.callTool({ name: "hub_openView", arguments: view });
    expect(seen).toMatchObject([{ pane: "right" }]);
    await client.close();
  });
});

describe("devhub calls as an agent, in a session or not (ADR 0006)", () => {
  async function inSession(argv: string[], fetch: Fetch = hub().fetch) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(argv, {
      env: { DEV_HUB_PORT: "5999", DEV_HUB_SESSION_ID: "s1" },
      fetch,
      out: (t) => out.push(t),
      err: (t) => err.push(t),
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  it("refuses approve verbs without calling them, and says to use the UI", async () => {
    let posted = false;
    const { fetch } = hub();
    const watch: Fetch = async (url, init) => {
      if (init?.method === "POST") posted = true;
      return fetch(url, init);
    };
    for (const refused of [
      await inSession(["demo.approve", "{}"], watch),
      await cli(["demo.approve", "{}"], watch),
    ]) {
      expect(refused.code).toBe(1);
      expect(refused.err).toContain("dev-hub UI");
    }
    expect(posted).toBe(false);
  });

  it("refuses `agents: false` verbs too, which the server would refuse", async () => {
    for (const refused of [await inSession(["demo.mine", "{}"]), await cli(["demo.mine", "{}"])]) {
      expect(refused.code).toBe(1);
      expect(refused.err).toContain("demo.mine is the person's alone");
    }
  });

  it("calls other verbs as an agent, with no calling session (DEV_HUB_SESSION_ID can be faked)", async () => {
    expect(JSON.parse((await inSession(["demo.whoami", "{}"])).out)).toEqual({ caller: "agent" });
    expect(JSON.parse((await cli(["demo.whoami", "{}"])).out)).toEqual({ caller: "agent" });
  });

  it("says so in its usage", async () => {
    expect((await cli([])).out).toContain("done\nin the dev-hub UI");
  });
});

describe("hub.setFeature, the user's alone", () => {
  // A hub with the user's switches: two features installed, one running.
  function switchHub() {
    const file = join(mkdtempSync(join(tmpdir(), "dev-hub-cli-switches-")), "features.json");
    const extra = defineFeature({ name: "extra", description: "Another feature.", verbs: [] });
    const switches = createFeatureSwitches({
      installed: [demo, extra],
      defaults: ["demo"],
      file,
    });
    const { app } = createApp({
      registry: createRegistry([demo], { switches }),
      db: openDatabase(":memory:"),
      bus: createEventBus(),
    });
    const fetch: Fetch = async (url, init) => app.request(url, init);
    return { fetch, file };
  }

  it("is no MCP tool and refused when called by name", async () => {
    const { fetch, file } = switchHub();
    const server = createMcpServer(createHubClient("http://127.0.0.1:5999", fetch));
    const client = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("hub_installedFeatures");
    expect(names).not.toContain("hub_setFeature");
    const refused = await client.callTool({
      name: "hub_setFeature",
      arguments: { name: "extra", on: true },
    });
    expect(refused).toMatchObject({ isError: true });
    expect(existsSync(file)).toBe(false);
    await client.close();
  });

  it("is refused to `devhub`, in a session or not", async () => {
    const { fetch, file } = switchHub();
    const argv = ["hub.setFeature", '{"name":"extra","on":true}'];
    const inSession = await run(argv, {
      env: { DEV_HUB_PORT: "5999", DEV_HUB_SESSION_ID: "s1" },
      fetch,
      out: () => {},
      err: () => {},
    });
    expect(inSession).toBe(1);
    expect(existsSync(file)).toBe(false);
    expect((await cli(argv, fetch)).code).toBe(1);
    expect(existsSync(file)).toBe(false);
  });
});
