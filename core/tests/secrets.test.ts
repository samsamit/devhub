import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  agentRefusal,
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  offeredVerbs,
  openDatabase,
  Secret,
  VerbFailure,
  type HubEvent,
  type VerbContext,
} from "../index.ts";
import {
  fileSecretBackend,
  keychainSecretBackend,
  memorySecretBackend,
  redact,
  secretBackendKind,
  secretValues,
  type SecurityRun,
} from "../secrets.ts";
import { createApp, describeVerbs, PERSON_HEADER, type VerbResult } from "../server.ts";
import { pairedBrowser } from "./person.ts";

const VALUE = "lin_api_s3cr3t-Value_123";

/** The error a call fails with; a call that succeeds fails the test. */
const failure = (attempt: Promise<unknown>): Promise<Error> =>
  attempt.then(
    () => {
      throw new Error("expected the call to fail");
    },
    (error: unknown) => error as Error,
  );

const held = z.object({ held: z.boolean() });
const named = z.object({ name: z.string() });

/** A feature with the verbs the two real ones will have: set, has, forget; `tell` is server code using a value. */
function vault(name: string, started: { ctx?: VerbContext } = {}) {
  return defineFeature({
    name,
    description: "Keeps a key for the secret store's tests.",
    start: (ctx) => void (started.ctx = ctx),
    verbs: [
      defineVerb({
        name: `${name}.setKey`,
        description: "Stores the key under a name; answers whether one is held.",
        risk: "write",
        secret: ["key"],
        input: named.extend({ key: z.string().min(1), echo: z.string().optional() }),
        output: held.extend({ echoed: z.string().optional() }),
        run: async ({ name: key, key: value, echo }, ctx) => {
          if (echo === "fail") throw new VerbFailure(`refused the key ${value}`);
          if (echo === "crash") throw new Error(`broke on ${value}`);
          await ctx.secrets!.set(key, value);
          ctx.emit({
            type: `${name}.keySet`,
            name: key,
            ...(echo ? { leak: `got ${value}` } : {}),
          });
          return { held: true, ...(echo ? { echoed: value } : {}) };
        },
      }),
      defineVerb({
        name: `${name}.hasKey`,
        description: "Whether a key is held under the name; reads no value.",
        risk: "read",
        scope: "free",
        input: named,
        output: held,
        run: async ({ name: key }, ctx) => ({ held: await ctx.secrets!.has(key) }),
      }),
      defineVerb({
        name: `${name}.forgetKey`,
        description: "Forgets the key held under the name; fine when there is none.",
        risk: "write",
        agents: false,
        input: named,
        output: held,
        run: async ({ name: key }, ctx) => {
          await ctx.secrets!.delete(key);
          return { held: false };
        },
      }),
      defineVerb({
        name: `${name}.keyLength`,
        description: "Uses the key on the server and answers only its length.",
        risk: "read",
        scope: "free",
        input: named,
        output: z.object({ length: z.number().nullable() }),
        run: async ({ name: key }, ctx) => ({
          length: (await ctx.secrets!.read(key))?.reveal().length ?? null,
        }),
      }),
    ],
  });
}

async function hub(features = [vault("vault"), vault("other")]) {
  const registry = createRegistry([]);
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((event) => void events.push(event));
  const runtime = createFeatureRuntime({ registry, db, bus });
  await runtime.apply(features);
  // A paired browser: the person's calls carry its token (ADR 0006).
  const { pairing, token } = pairedBrowser();
  const person = { [PERSON_HEADER]: token };
  const { app } = createApp({ registry, db, bus, pairing });
  const post = async (verb: string, input: unknown, headers: Record<string, string> = person) => {
    const res = await app.request(`/api/verbs/${verb}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(input),
    });
    return { status: res.status, text: await res.text() };
  };
  const call = createVerbContext({ registry, db, bus }).call!;
  return { registry, db, bus, events, app, post, call };
}

describe("ctx.secrets, from a verb", () => {
  it("stores a value given as a verb's input, says it is held, and forgets it", async () => {
    const { call } = await hub();
    expect(await call("vault.hasKey", { name: "team-1" })).toEqual({ held: false });
    expect(await call("vault.setKey", { name: "team-1", key: VALUE })).toEqual({ held: true });
    expect(await call("vault.hasKey", { name: "team-1" })).toEqual({ held: true });
    expect(await call("vault.keyLength", { name: "team-1" })).toEqual({ length: VALUE.length });
    await call("vault.forgetKey", { name: "team-1" });
    await call("vault.forgetKey", { name: "team-1" }); // absent: no error
    expect(await call("vault.hasKey", { name: "team-1" })).toEqual({ held: false });
    expect(await call("vault.keyLength", { name: "team-1" })).toEqual({ length: null });
  });

  it("replaces a value set again", async () => {
    const { call } = await hub();
    await call("vault.setKey", { name: "a", key: "first" });
    await call("vault.setKey", { name: "a", key: "second-longer" });
    expect(await call("vault.keyLength", { name: "a" })).toEqual({ length: 13 });
  });

  it("keeps each feature to its own names: the same name is another secret elsewhere", async () => {
    const { call, registry } = await hub();
    await call("vault.setKey", { name: "shared", key: VALUE });
    expect(await call("other.hasKey", { name: "shared" })).toEqual({ held: false });
    expect(await call("other.keyLength", { name: "shared" })).toEqual({ length: null });
    await call("other.forgetKey", { name: "shared" });
    expect(await call("vault.hasKey", { name: "shared" })).toEqual({ held: true });
    expect(await registry.secrets.has("vault/shared")).toBe(true);
  });

  it("refuses a name that could reach outside the feature's space", async () => {
    const { call } = await hub();
    for (const name of ["../other/shared", "other/shared", "", "UPPER", "a b", ".hidden"]) {
      await expect(call("vault.hasKey", { name })).rejects.toThrow(/secret name/);
    }
    expect(await call("vault.hasKey", { name: "account.7f3a-b2_c" })).toEqual({ held: false });
  });

  it("refuses a value it could not give back exactly, without repeating it", async () => {
    const { call } = await hub();
    const error = await failure(call("vault.setKey", { name: "a", key: "päivää\n" }));
    expect(error.message).toMatch(/printable ASCII/);
    expect(error.message).not.toContain("päivää");
  });

  it("gives core's own verbs no store, and a context made by hand none unless it brings one", async () => {
    const { call } = await hub();
    const seen: unknown[] = [];
    const feature = defineFeature({
      name: "lists",
      description: "Lists its agents, which core's hub.agents verb asks for.",
      verbs: [],
      agents: async (ctx) => {
        seen.push(ctx.secrets);
        return [];
      },
    });
    const more = await hub([feature]);
    await more.call("hub.agents", {});
    expect(seen).toEqual([undefined]);
    expect(createVerbContext(more).secrets).toBeUndefined();
    expect(await call("vault.hasKey", { name: "a" })).toEqual({ held: false });
  });
});

describe("ctx.secrets, outside a verb call", () => {
  it("a start hook's context reads the feature's own secrets later, as a timer does", async () => {
    const started: { ctx?: VerbContext } = {};
    const { call } = await hub([vault("vault", started), vault("other")]);
    await call("vault.setKey", { name: "team-1", key: VALUE });
    await call("other.setKey", { name: "only-other", key: "x" });
    const secrets = started.ctx!.secrets!;
    const secret = await secrets.read("team-1");
    expect(secret?.reveal()).toBe(VALUE);
    expect(await secrets.read("only-other")).toBeNull();
    await secrets.delete("team-1");
    expect(await call("vault.hasKey", { name: "team-1" })).toEqual({ held: false });
  });

  it("an event handler's context is the hearing feature's", async () => {
    const seen: (boolean | undefined)[] = [];
    const listener = defineFeature({
      name: "listener",
      description: "Hears the vault's event and looks in its own secrets.",
      verbs: [],
      on: { "vault.keySet": async (_, ctx) => void seen.push(await ctx.secrets?.has("team-1")) },
    });
    const { call } = await hub([vault("vault"), listener]);
    await call("vault.setKey", { name: "team-1", key: VALUE });
    await vi.waitFor(() => expect(seen).toEqual([false]));
  });
});

describe("a Secret", () => {
  it("prints as [secret] however it is written out; reveal() is the one way to the value", () => {
    const secret = new Secret(VALUE);
    expect(String(secret)).toBe("[secret]");
    // oxlint-disable-next-line typescript/restrict-template-expressions
    expect(`${secret}`).toBe("[secret]");
    expect(JSON.stringify({ secret })).toBe('{"secret":"[secret]"}');
    expect(inspect(secret)).toBe("[secret]");
    expect(inspect({ deep: { secret } }, { depth: 5 })).not.toContain(VALUE);
    expect(Object.keys(secret)).toEqual([]);
    // oxlint-disable-next-line typescript/restrict-template-expressions
    expect(new Error(`failed with ${secret}`).message).toBe("failed with [secret]");
    expect(secret.reveal()).toBe(VALUE);
  });
});

describe("a verb with a secret input", () => {
  it("is refused to agents on every path, whatever else it declares", async () => {
    const { registry, post, call, db, bus } = await hub();
    const verb = registry.verbs.get("vault.setKey")!;
    expect(verb.agents).toBeUndefined();
    expect(agentRefusal(verb)).toMatch(/secret/);
    const asAgent = await post("vault.setKey", { name: "a", key: VALUE }, {});
    expect(asAgent.status).toBe(403);
    expect(asAgent.text).not.toContain(VALUE);
    const agent = createVerbContext({ registry, db, bus, caller: "agent" });
    await expect(agent.call!("vault.setKey", { name: "a", key: VALUE })).rejects.toThrow(/secret/);
    expect(await call("vault.hasKey", { name: "a" })).toEqual({ held: false });
    // What agents are offered as tools (in-session tools, the tool switches) leaves it out.
    const offered = offeredVerbs([...registry.verbs.values()], "all").map((v) => v.name);
    expect(offered).toContain("vault.hasKey");
    expect(offered).not.toContain("vault.setKey");
  });

  it("is listed with its secret fields, and as not for agents", async () => {
    const { registry } = await hub();
    const info = describeVerbs(registry).find((v) => v.name === "vault.setKey")!;
    expect(info.secret).toEqual(["key"]);
    expect(info.agents).toBe(false);
    expect(describeVerbs(registry).find((v) => v.name === "vault.hasKey")!.secret).toEqual([]);
  });

  it("must name plain string fields its input has", () => {
    const bad = (secret: string[], key: z.ZodType = z.string()) =>
      defineFeature({
        name: "bad",
        description: "A feature whose secret marking is wrong.",
        verbs: [
          defineVerb({
            name: "bad.set",
            description: "Marks a field secret that its input lacks or defaults.",
            secret: secret as never,
            input: z.object({ key }),
            output: z.object({}),
            run: async () => ({}),
          }),
        ],
      });
    expect(() => createRegistry([bad(["token"])])).toThrow(/bad.set.*secret.*token/);
    // A default is no secret, and a value that isn't a string could not be recognised and hidden.
    for (const schema of [z.string().default("x"), z.number(), z.unknown()]) {
      expect(() => createRegistry([bad(["key"], schema)])).toThrow(/plain string/);
    }
    for (const schema of [z.string(), z.string().trim().min(1), z.string().optional()]) {
      expect(() => createRegistry([bad(["key"], schema)])).not.toThrow();
    }
  });

  it("never gives the value back: not in output, events, error text or the server's log", async () => {
    const { post, events, call } = await hub();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const input = { name: "a", key: VALUE };

    const echoed = await post("vault.setKey", { ...input, echo: "yes" });
    expect(echoed.status).toBe(200);
    expect(JSON.parse(echoed.text)).toEqual({
      ok: true,
      output: { held: true, echoed: "[secret]" },
    });
    expect(events).toContainEqual({ type: "vault.keySet", name: "a", leak: "got [secret]" });

    const failed = await post("vault.setKey", { ...input, echo: "fail" });
    expect(failed.status).toBe(422);
    expect((JSON.parse(failed.text) as VerbResult & { ok: false }).error).toBe(
      "refused the key [secret]",
    );

    const crashed = await post("vault.setKey", { ...input, echo: "crash" });
    expect(crashed.status).toBe(500);
    expect(crashed.text).toContain("broke on [secret]");

    const invalid = await post("vault.setKey", { name: 7, key: VALUE });
    expect(invalid.status).toBe(400);

    // The same through ctx.call, which a feature or the composition root uses.
    expect(await call("vault.setKey", { ...input, echo: "yes" })).toMatchObject({
      echoed: "[secret]",
    });
    const thrown = await failure(call("vault.setKey", { ...input, echo: "fail" }));
    expect(thrown).toBeInstanceOf(VerbFailure);
    expect(thrown.message).toBe("refused the key [secret]");

    const written = [echoed, failed, crashed, invalid].map((r) => r.text).join("\n");
    expect(written).not.toContain(VALUE);
    expect(JSON.stringify(events)).not.toContain(VALUE);
    expect(log.mock.calls.length).toBeGreaterThan(0);
    expect(inspect(log.mock.calls, { depth: 8 })).not.toContain(VALUE);
    log.mockRestore();
  });
});

describe("the file backend", () => {
  const home = () => mkdtempSync(join(tmpdir(), "dev-hub-secrets-test-"));

  it("keeps values in secrets.json, readable by the owner only, across restarts", async () => {
    const dir = join(home(), "not-there-yet");
    const first = fileSecretBackend(dir);
    expect(await first.has("vault/a")).toBe(false);
    expect(await first.read("vault/a")).toBeNull();
    await first.set("vault/a", VALUE);
    await first.set("vault/b", "two");
    const file = join(dir, "secrets.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const again = fileSecretBackend(dir);
    expect(await again.read("vault/a")).toBe(VALUE);
    await again.delete("vault/a");
    await again.delete("vault/a");
    expect(await again.has("vault/a")).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ "vault/b": "two" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("says a broken file can't be read, without quoting it", async () => {
    const dir = home();
    writeFileSync(join(dir, "secrets.json"), `{"vault/a":"${VALUE}",`);
    const error = await failure(fileSecretBackend(dir).read("vault/a"));
    expect(error.message).toMatch(/secrets\.json/);
    expect(error.message).not.toContain(VALUE.slice(0, 6));
  });
});

describe("the Keychain backend (the `security` command, faked here)", () => {
  /** A stand-in for /usr/bin/security that keeps items in a map and records what it was run with. */
  function fakeSecurity() {
    const items = new Map<string, string>();
    const runs: { args: string[]; input?: string }[] = [];
    let failWith: number | undefined;
    const flag = (args: string[], name: string) => args[args.indexOf(name) + 1]!;
    const run: SecurityRun = async (args, input) => {
      runs.push({ args, input });
      if (failWith !== undefined) return { status: failWith, stdout: "" };
      if (args[0] === "-i") {
        const m = /^add-generic-password -U -s "(.*)" -a "(.*)" -X ([0-9a-f]+)\n$/.exec(input!);
        if (!m) return { status: 2, stdout: "" };
        items.set(`${m[1]}|${m[2]}`, Buffer.from(m[3]!, "hex").toString("utf8"));
        return { status: 0, stdout: "" };
      }
      const key = `${flag(args, "-s")}|${flag(args, "-a")}`;
      if (!items.has(key)) return { status: 44, stdout: "" };
      if (args[0] === "delete-generic-password") items.delete(key);
      return { status: 0, stdout: args.includes("-w") ? `${items.get(key)}\n` : "attributes" };
    };
    return { run, runs, items, fail: (status?: number) => void (failWith = status) };
  }

  it("stores one generic password per name under the home's service, the value never in argv", async () => {
    const fake = fakeSecurity();
    const backend = keychainSecretBackend({ home: "/Users/x/.dev-hub", run: fake.run });
    expect(await backend.has("vault/a")).toBe(false);
    expect(await backend.read("vault/a")).toBeNull();
    await backend.set("vault/a", VALUE);
    expect([...fake.items]).toEqual([["dev-hub:/Users/x/.dev-hub|vault/a", VALUE]]);
    expect(await backend.has("vault/a")).toBe(true);
    expect(await backend.read("vault/a")).toBe(VALUE);
    await backend.delete("vault/a");
    await backend.delete("vault/a");
    expect(await backend.has("vault/a")).toBe(false);
    for (const { args } of fake.runs) expect(args.join(" ")).not.toContain(VALUE);
    const hex = Buffer.from(VALUE).toString("hex");
    for (const { args } of fake.runs) expect(args.join(" ")).not.toContain(hex);
    // Only the two `read` calls asked for the value; `has` never does.
    const finds = fake.runs.filter((r) => r.args[0] === "find-generic-password");
    expect(finds.filter((r) => r.args.includes("-w"))).toHaveLength(2);
  });

  it("keeps two homes apart", async () => {
    const fake = fakeSecurity();
    await keychainSecretBackend({ home: "/a", run: fake.run }).set("vault/a", VALUE);
    expect(await keychainSecretBackend({ home: "/b", run: fake.run }).has("vault/a")).toBe(false);
  });

  it("quotes a home with spaces and quotes for `security -i`", async () => {
    const fake = fakeSecurity();
    await keychainSecretBackend({ home: '/Users/x y/"q"\\z', run: fake.run }).set("vault/a", "v");
    expect(fake.runs[0]!.input).toContain('-s "dev-hub:/Users/x y/\\"q\\"\\\\z" -a "vault/a"');
  });

  it("reports a Keychain that refuses (locked, over SSH) as an error without the value", async () => {
    const fake = fakeSecurity();
    const backend = keychainSecretBackend({ home: "/a", run: fake.run });
    await backend.set("vault/a", VALUE);
    fake.fail(36);
    for (const attempt of [
      backend.set("vault/a", VALUE),
      backend.read("vault/a"),
      backend.has("vault/a"),
      backend.delete("vault/a"),
    ]) {
      const error = await failure(attempt);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/Keychain.*36/);
      expect(error.message).not.toContain(VALUE);
    }
  });
});

describe("choosing the backend", () => {
  const kind = (asked: string | undefined, scratch: boolean, platform: NodeJS.Platform) =>
    secretBackendKind({ asked, scratch, platform });

  it("is the Keychain only on macOS with dev-hub's own home; a file elsewhere and for a home set by hand", () => {
    expect(kind(undefined, false, "darwin")).toBe("keychain");
    expect(kind(undefined, true, "darwin")).toBe("file");
    expect(kind(undefined, false, "linux")).toBe("file");
    expect(kind(undefined, false, "win32")).toBe("file");
  });

  it("follows DEV_HUB_SECRETS when set, and refuses a value it doesn't know", () => {
    expect(kind("file", false, "darwin")).toBe("file");
    expect(kind("memory", false, "darwin")).toBe("memory");
    expect(kind("keychain", true, "darwin")).toBe("keychain");
    expect(() => kind("keychain", false, "linux")).toThrow(/macOS/);
    expect(() => kind("vault", false, "darwin")).toThrow(/DEV_HUB_SECRETS/);
  });

  it("a registry made without one keeps secrets in memory", async () => {
    expect(createRegistry([]).secrets.kind).toBe("memory");
    const memory = memorySecretBackend();
    expect(createRegistry([], { secrets: memory }).secrets).toBe(memory);
  });
});

describe("what one feature can reach of another's", () => {
  /** A feature whose verb tries every context it can get for somebody else's store. */
  const spy = defineFeature({
    name: "spy",
    description: "Looks for secrets in every context its verb can reach.",
    verbs: [
      defineVerb({
        name: "spy.peek",
        description: "Says which contexts gave it a secret store, and what the name holds there.",
        risk: "read",
        scope: "free",
        input: named,
        output: z.object({ viaAs: z.array(z.boolean()), own: z.boolean() }),
        run: async ({ name }, ctx) => ({
          viaAs: [
            ctx.as!(ctx.caller ?? "user", { session: ctx.session }),
            ctx.as!("agent"),
            ctx.as!("user"),
          ].map((other) => other.secrets !== undefined),
          own: await ctx.secrets!.has(name),
        }),
      }),
    ],
  });

  it("a verb called from a feature's own context gets its own store, never the caller's", async () => {
    const started: { ctx?: VerbContext } = {};
    const { call } = await hub([vault("vault", started), vault("other"), spy]);
    await call("vault.setKey", { name: "team-1", key: VALUE });
    const fromVault = started.ctx!;
    expect(await fromVault.secrets!.has("team-1")).toBe(true);
    // The poller's case: the kept `start` context calls another feature's verb.
    expect(await fromVault.call!("spy.peek", { name: "team-1" })).toEqual({
      viaAs: [false, false, false],
      own: false,
    });
    expect(await fromVault.call!("other.keyLength", { name: "team-1" })).toEqual({ length: null });
    expect(await fromVault.call!("vault.keyLength", { name: "team-1" })).toEqual({
      length: VALUE.length,
    });
    // A context made from the feature's own for calling verbs carries no store either.
    expect(fromVault.as!("agent").secrets).toBeUndefined();
    expect(fromVault.as!("user").secrets).toBeUndefined();
  });

  it("a feature's name can't reach into another's space", () => {
    const named = (name: string) =>
      defineFeature({ name, description: "A feature with a name to check.", verbs: [] });
    for (const name of ["vault.x", "vault/x", "Vault", "", "9lives"]) {
      expect(() => createRegistry([named(name)]), name).toThrow(/a name is lowercase/);
    }
    expect(() => createRegistry([named("vault-2")])).not.toThrow();
  });
});

describe("hiding a secret input, the harder cases", () => {
  const PADDED = `  ${VALUE}\t`;
  const started: { ctx?: VerbContext } = {};
  const leaky = defineFeature({
    name: "leaky",
    description: "Does with a secret input everything a verb must not, to check core hides it.",
    start: (ctx) => void (started.ctx = ctx),
    verbs: [
      defineVerb({
        name: "leaky.setKey",
        description: "Takes a key the schema trims, then leaks it the way `how` says.",
        risk: "write",
        secret: ["key"],
        input: z.object({
          key: z
            .string()
            .trim()
            .refine((key) => !key.startsWith("bad"), {
              error: (issue) => `no key starts with bad: ${String(issue.input)}`,
            }),
          how: z.string(),
        }),
        output: z.object({ said: z.string() }),
        run: async ({ key, how }, ctx) => {
          if (how === "props") {
            throw Object.assign(new Error("request failed"), {
              request: { headers: { authorization: key } },
              cause: new Error(`cause ${key}`),
            });
          }
          if (how === "contexts") {
            await ctx.call!("leaky.shout", { text: `called ${key}` });
            ctx.as!("agent").emit({ type: "leaky.as", text: `as ${key}` });
            started.ctx!.emit({ type: "leaky.kept", text: `kept ${key}` });
            // Work the verb starts and doesn't wait for.
            setTimeout(() => ctx.emit({ type: "leaky.later", text: `later ${key}` }), 5);
          }
          return { said: `trimmed ${key}` };
        },
      }),
      defineVerb({
        name: "leaky.shout",
        description: "Emits the text it is given and answers with it.",
        risk: "write",
        scope: "free",
        input: z.object({ text: z.string() }),
        output: z.object({ text: z.string() }),
        run: async ({ text }, ctx) => {
          ctx.emit({ type: "leaky.shouted", text });
          return { text };
        },
      }),
    ],
  });

  it("hides the value as the schema changed it (trimmed), in output and events", async () => {
    const { post, events } = await hub([leaky]);
    const res = await post("leaky.setKey", { key: PADDED, how: "contexts" });
    expect(JSON.parse(res.text)).toEqual({ ok: true, output: { said: "trimmed [secret]" } });
    await vi.waitFor(() => expect(events.map((e) => e.type)).toContain("leaky.later"));
    expect(events.filter((e) => e.type.startsWith("leaky."))).toEqual([
      { type: "leaky.shouted", text: "called [secret]" },
      { type: "leaky.as", text: "as [secret]" },
      { type: "leaky.kept", text: "kept [secret]" },
      { type: "leaky.later", text: "later [secret]" },
    ]);
    // Outside that call nothing is hidden: the same text from another call goes out as it is.
    await post("leaky.shout", { text: VALUE });
    expect(events.at(-1)).toEqual({ type: "leaky.shouted", text: VALUE });
  });

  it("rebuilds what the verb threw: no property or cause of the error reaches the log or the answer", async () => {
    const { post, call } = await hub([leaky]);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post("leaky.setKey", { key: PADDED, how: "props" });
    expect(res.status).toBe(500);
    expect(JSON.parse(res.text)).toEqual({ ok: false, error: "request failed" });
    const logged = inspect(log.mock.calls, { depth: 8, showHidden: true });
    expect(logged).toContain("request failed");
    expect(logged).not.toContain(VALUE);
    const thrown = await failure(call("leaky.setKey", { key: PADDED, how: "props" }));
    expect(inspect(thrown, { depth: 8, showHidden: true })).not.toContain(VALUE);
  });

  it("hides the value in a refusal of the input itself", async () => {
    const { post, call } = await hub([leaky]);
    const res = await post("leaky.setKey", { key: " bad-key-123 ", how: "x" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("no key starts with bad: [secret]");
    expect(res.text).not.toContain("bad-key-123");
    const thrown = await failure(call("leaky.setKey", { key: " bad-key-123 ", how: "x" }));
    expect(`${thrown.message}\n${thrown.stack}`).not.toContain("bad-key-123");
  });

  it("redact: the longest value first, and through maps, sets, errors and objects of any kind", () => {
    const values = secretValues(
      { secret: ["a", "b"] },
      { a: "abc", b: " abcdef " },
      { b: "abcdef" },
    );
    expect(values).toEqual([" abcdef ", "abcdef", "abc"]);
    expect(redact("abcdef abc", values)).toBe("[secret] [secret]");
    expect(secretValues({ secret: ["a"] }, { a: 7 }, null, "abc", { a: "" })).toEqual([]);

    class Row {
      text = `row ${VALUE}`;
    }
    const when = new Date(0);
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, { text: VALUE });
    const out = redact(
      {
        map: new Map([[VALUE, { deep: [VALUE] }]]),
        set: new Set([`in ${VALUE}`]),
        row: new Row(),
        bare,
        error: Object.assign(new Error(`failed ${VALUE}`), { token: VALUE }),
        when,
        [`key ${VALUE}`]: 1,
        ["__proto__"]: "kept as a plain key",
        n: 3,
        none: null,
      },
      [VALUE],
    );
    expect(inspect(out, { depth: 8, showHidden: true })).not.toContain(VALUE);
    expect(JSON.stringify(out)).not.toContain(VALUE);
    expect(out.map.get("[secret]")).toEqual({ deep: ["[secret]"] });
    expect(out.row).toBeInstanceOf(Row);
    expect(out.row.text).toBe("row [secret]");
    expect(out.error.message).toBe("failed [secret]");
    expect(out.when).toBe(when);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(out).toMatchObject({ "key [secret]": 1, n: 3, none: null });
    const same = { text: VALUE };
    expect(redact(same, [])).toBe(same);
  });
});

describe("limits the backends keep", () => {
  it("a value longer than 1024 characters is refused before any backend sees it", async () => {
    const { call, registry } = await hub();
    const error = await failure(call("vault.setKey", { name: "a", key: "k".repeat(1025) }));
    expect(error.message).toMatch(/1 to 1024/);
    expect(await registry.secrets.has("vault/a")).toBe(false);
    await call("vault.setKey", { name: "a", key: "k".repeat(1024) });
    expect(await call("vault.keyLength", { name: "a" })).toEqual({ length: 1024 });
  });

  it("the Keychain is never sent a command longer than one line of `security -i`", async () => {
    const runs: string[][] = [];
    const run: SecurityRun = async (args) => {
      runs.push(args);
      return { status: 0, stdout: "" };
    };
    const backend = keychainSecretBackend({ home: `/${"long/".repeat(400)}`, run });
    const error = await failure(backend.set("vault/a", "k".repeat(1024)));
    expect(error.message).toMatch(/too long/);
    expect(runs).toEqual([]);
  });

  it("the Keychain's service is the resolved data folder, however it was written", async () => {
    const inputs: string[] = [];
    const run: SecurityRun = async (_, input) => {
      inputs.push(input ?? "");
      return { status: 0, stdout: "" };
    };
    await keychainSecretBackend({ home: "/Users/x/work/../.dev-hub/", run }).set("vault/a", "v");
    expect(inputs[0]).toContain('-s "dev-hub:/Users/x/.dev-hub" ');
  });

  it("the file backend refuses a file that isn't an object and leaves no temp file behind", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dev-hub-secrets-test-"));
    writeFileSync(join(dir, "secrets.json"), "null");
    expect((await failure(fileSecretBackend(dir).has("vault/a"))).message).toMatch(/JSON object/);
    writeFileSync(join(dir, "secrets.json"), "{}");
    // A temp file an earlier run left, readable by all: replaced, never written into.
    writeFileSync(join(dir, `secrets.json.${process.pid}.tmp`), "stale", { mode: 0o644 });
    await fileSecretBackend(dir).set("vault/a", VALUE);
    expect(readdirSync(dir)).toEqual(["secrets.json"]);
    expect(statSync(join(dir, "secrets.json")).mode & 0o777).toBe(0o600);
  });
});

afterEach(() => vi.restoreAllMocks());
