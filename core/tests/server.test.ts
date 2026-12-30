import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  createEventBus,
  createFileStore,
  createRegistry,
  defineFeature,
  defineVerb,
  openDatabase,
  VerbFailure,
} from "../index.ts";
import {
  byteRange,
  createApp,
  createPairing,
  PERSON_HEADER,
  PERSON_PROTOCOL,
  startServer,
  type RunningServer,
} from "../server.ts";
import { browserKey, pairedBrowser } from "./person.ts";

const add = defineVerb({
  name: "demo.add",
  description: "Adds an item and announces it.",
  input: z.object({ id: z.string() }),
  output: z.object({ id: z.string() }),
  run: async ({ id }, ctx) => {
    ctx.emit({ type: "demo.added", item: { id } });
    return { id };
  },
});
const fail = defineVerb({
  name: "demo.fail",
  description: "Always fails.",
  input: z.object({}),
  output: z.object({}),
  run: async () => {
    throw new Error("nope");
  },
});

const refuse = defineVerb({
  name: "demo.refuse",
  description: "Always refuses, the way a verb rejects bad input it can explain.",
  input: z.object({}),
  output: z.object({}),
  run: async () => {
    throw new VerbFailure("that item already exists");
  },
});

function deps() {
  return {
    registry: createRegistry([
      defineFeature({ name: "demo", description: "A demo.", verbs: [add, fail, refuse] }),
    ]),
    db: openDatabase(":memory:"),
    bus: createEventBus(),
  };
}

const post = (body: string) => ({
  method: "POST",
  body,
  headers: { "content-type": "application/json" },
});

describe("GET /api/appearance.css", () => {
  it("serves the appearance as CSS to any local page, paired or not, and follows a change", async () => {
    const d = deps();
    const { app } = createApp(d);
    const first = await app.request("/api/appearance.css");
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("text/css");
    expect(first.headers.get("cache-control")).toBe("no-cache");
    expect(await first.text()).toContain("--dh-mode: system;");
    const set = d.registry.verbs.get("hub.setAppearance")!;
    await set.run(set.input.parse({ mode: "dark" }), { db: d.db, emit: () => {} });
    expect(await (await app.request("/api/appearance.css")).text()).toContain("--dh-mode: dark;");
  });

  it("serves a bundled font by its key, and nothing else", async () => {
    const { app } = createApp(deps());
    const font = await app.request("/api/fonts/inter.woff2");
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type")).toBe("font/woff2");
    expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
    for (const bad of ["../../package.json", "inter", "nope.woff2", "%2e%2e%2fserver.ts"]) {
      expect((await app.request(`/api/fonts/${bad}`)).status, bad).toBe(404);
    }
    const foreign = await app.request("/api/fonts/inter.woff2", {
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(foreign.status).toBe(403);
  });

  it("refuses a stylesheet load from another site", async () => {
    const { app } = createApp(deps());
    const asked = (site: string) =>
      app.request("/api/appearance.css", { headers: { "sec-fetch-site": site } });
    expect((await asked("cross-site")).status).toBe(403);
    expect((await asked("same-site")).status).toBe(403);
    expect((await asked("same-origin")).status).toBe(200);
    expect((await asked("none")).status).toBe(200);
  });
});

describe("GET /api/files/:id (core's file store)", () => {
  const VIDEO = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]),
    Buffer.from("webm"),
    Buffer.alloc(100, 7),
  ]);
  async function served() {
    const d = deps();
    const files = createFileStore({ root: mkdtempSync(join(tmpdir(), "route-")), db: d.db });
    const registry = createRegistry(
      [defineFeature({ name: "demo", description: "A demo.", verbs: [] })],
      {
        files,
      },
    );
    const app = createApp({ ...d, registry }).app;
    const video = await files
      .of("demo")
      .put("o", "clip.webm", { bytes: VIDEO }, { maxBytes: 1000 });
    const notes = await files
      .of("demo")
      .put("o", "notes.txt", { bytes: Buffer.from("hi") }, { maxBytes: 9 });
    const off = await files.of("gone").put("o", "clip.webm", { bytes: VIDEO }, { maxBytes: 1000 });
    return { app, video, notes, off };
  }

  it("serves a running feature's video by id, whole or by range, with headers that run nothing", async () => {
    const { app, video } = await served();
    const whole = await app.request(`/api/files/${video.id}`);
    expect(whole.status).toBe(200);
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(VIDEO);
    expect(Object.fromEntries(whole.headers)).toMatchObject({
      "content-type": "video/webm",
      "content-length": String(VIDEO.length),
      "accept-ranges": "bytes",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": "inline",
      "cache-control": "private, max-age=31536000, immutable",
    });

    const part = await app.request(`/api/files/${video.id}`, { headers: { range: "bytes=4-11" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 4-11/${VIDEO.length}`);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(VIDEO.subarray(4, 12));
    const past = await app.request(`/api/files/${video.id}`, { headers: { range: "bytes=999-" } });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe(`bytes */${VIDEO.length}`);

    const head = await app.request(`/api/files/${video.id}`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(VIDEO.length));
  });

  it("is a 404 for anything else: not media, a feature that isn't running, an unknown id", async () => {
    const { app, notes, off } = await served();
    for (const id of [notes.id, off.id, "00000000-0000-0000-0000-000000000000", "..%2Fx"]) {
      expect((await app.request(`/api/files/${id}`)).status).toBe(404);
    }
  });
});

describe("byteRange", () => {
  it.each([
    ["bytes=0-", [0, 99]],
    ["bytes=4-11", [4, 11]],
    ["bytes=90-9999", [90, 99]],
    ["bytes=-3", [97, 99]],
    ["bytes=-999", [0, 99]],
    ["bytes=100-", "unsatisfiable"],
    ["bytes=5-2", null],
    ["BYTES=1-2", [1, 2]],
    ["bytes=-0", "unsatisfiable"],
    ["bytes=0-1,4-5", null],
    ["items=0-1", null],
    ["bytes=-", null],
    [undefined, null],
  ] as const)("%s of 100 bytes is %j", (header, want) => {
    expect(byteRange(header, 100)).toEqual(want);
  });
});

describe("HTTP API", () => {
  it("lists verbs with their JSON schemas", async () => {
    const { app } = createApp(deps());
    const res = await app.request("/api/verbs");
    const { verbs } = await res.json();
    expect(verbs.map((v: { name: string }) => v.name)).toEqual([
      "demo.add",
      "demo.fail",
      "demo.refuse",
      "hub.openView",
      "hub.features",
      "hub.context",
      "hub.customisations",
      "hub.customise",
      "hub.agents",
      "hub.agentTools",
      "hub.agentMakeup",
      "hub.setAgentTool",
      "hub.appearance",
      "hub.setAppearance",
      "hub.undoAppearance",
      "hub.appearanceHistory",
    ]);
    expect(verbs[0].input).toMatchObject({ type: "object", required: ["id"] });
    // Undeclared risk reads as write; the CLI and MCP server filter on it.
    expect(verbs[0].risk).toBe("write");
  });

  it("runs a verb and emits its event", async () => {
    const d = deps();
    const seen: unknown[] = [];
    d.bus.subscribe((e) => seen.push(e));
    const res = await createApp(d).app.request("/api/verbs/demo.add", post('{"id":"1"}'));
    expect(await res.json()).toEqual({ ok: true, output: { id: "1" } });
    expect(seen).toEqual([{ type: "demo.added", item: { id: "1" } }]);
  });

  it("answers 400 for input the schema rejects", async () => {
    const res = await createApp(deps()).app.request("/api/verbs/demo.add", post('{"id":1}'));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: expect.stringContaining("id") });
  });

  it("answers 400 for a body that is not JSON", async () => {
    const res = await createApp(deps()).app.request("/api/verbs/demo.add", post("{"));
    expect(res.status).toBe(400);
  });

  it("answers 415 when the body is not sent as JSON", async () => {
    const res = await createApp(deps()).app.request("/api/verbs/demo.add", {
      method: "POST",
      body: '{"id":"1"}',
      headers: { "content-type": "text/plain" },
    });
    expect(res.status).toBe(415);
  });

  it("refuses the event socket to a page from another site", async () => {
    const res = await createApp(deps()).app.request("/api/events", {
      headers: { origin: "https://evil.example", upgrade: "websocket" },
    });
    expect(res.status).toBe(403);
  });

  it("answers 404 for an unknown verb", async () => {
    const res = await createApp(deps()).app.request("/api/verbs/demo.nope", post("{}"));
    expect(res.status).toBe(404);
  });

  it("answers 422 without logging when a verb refuses with VerbFailure", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await createApp(deps()).app.request("/api/verbs/demo.refuse", post("{}"));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ ok: false, error: "that item already exists" });
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("answers 500 with the message when a verb throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await createApp(deps()).app.request("/api/verbs/demo.fail", post("{}"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "nope" });
    error.mockRestore();
  });
});

describe("local requests only (DNS rebinding)", () => {
  let server: RunningServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  /** A raw HTTP request, so the test can set Host the way a rebound page's browser does. */
  async function send(path: string, headers: Record<string, string>, method = "POST") {
    server ??= await startServer({ ...deps(), port: 0 });
    const port = server.port;
    return await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end(method === "POST" ? '{"id":"1"}' : undefined);
    });
  }
  const json = { "content-type": "application/json" };

  it("refuses a verb call whose Host is not a loopback name", async () => {
    expect(await send("/api/verbs/demo.add", { ...json, host: "evil.example:5274" })).toBe(403);
    expect(await send("/api/verbs", { host: "evil.example" }, "GET")).toBe(403);
  });

  it("refuses a verb call from another site's page", async () => {
    const origin = "https://evil.example";
    expect(await send("/api/verbs/demo.add", { ...json, host: "127.0.0.1", origin })).toBe(403);
  });

  it("refuses a page served by another local app", async () => {
    const headers = { ...json, host: "localhost:5274", origin: "http://localhost:3000" };
    expect(await send("/api/verbs/demo.add", headers)).toBe(403);
  });

  // A sandboxed frame (an agent's page, ADR 0003) has an opaque origin, sent as "null".
  it("refuses a verb call and the event socket from a sandboxed page (Origin null)", async () => {
    const host = "127.0.0.1:5274";
    expect(await send("/api/verbs/demo.add", { ...json, host, origin: "null" })).toBe(403);
    const socket = { host, origin: "null", upgrade: "websocket", connection: "Upgrade" };
    expect(await send("/api/events", socket, "GET")).toBe(403);
  });

  it("refuses the event socket to a rebound Host", async () => {
    const headers = { host: "evil.example", upgrade: "websocket", connection: "Upgrade" };
    expect(await send("/api/events", headers, "GET")).toBe(403);
  });

  it("serves loopback hosts on any port, with or without a local Origin", async () => {
    expect(await send("/api/verbs/demo.add", { ...json, host: "127.0.0.1:5274" })).toBe(200);
    expect(
      await send("/api/verbs/demo.add", {
        ...json,
        host: "localhost:5273",
        origin: "http://localhost:5273",
      }),
    ).toBe(200);
    expect(await send("/api/verbs/demo.add", { ...json, host: "[::1]:5274" })).toBe(200);
  });
});

describe("both loopbacks (ADR 0006)", () => {
  let server: RunningServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });
  const status = (host: string, port: number) =>
    new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host, port, path: "/api/pair", method: "GET" }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });

  it("answers on [::1] as on 127.0.0.1, so nothing else can answer localhost", async () => {
    server = await startServer({ ...deps(), port: 0 });
    expect(await status("127.0.0.1", server.port)).toBe(200);
    expect(await status("::1", server.port)).toBe(200);
  });

  it("refuses to start when another process holds [::1] on its port", async () => {
    const squatter = createServer();
    await new Promise<void>((done) => squatter.listen(0, "::1", done));
    const port = (squatter.address() as AddressInfo).port;
    try {
      await expect(startServer({ ...deps(), port })).rejects.toThrow(/another process listens/);
      // It let 127.0.0.1 go again.
      const again = createServer();
      await new Promise<void>((done) => again.listen(port, "127.0.0.1", done));
      await new Promise((done) => again.close(done));
    } finally {
      await new Promise((done) => squatter.close(done));
    }
  });
});

describe("event WebSocket", () => {
  let server: RunningServer | undefined;
  afterEach(() => server?.close());

  /** A server with one paired browser, and that browser's socket protocols. */
  async function pairedServer(d = deps()) {
    const { pairing, token } = pairedBrowser();
    server = await startServer({ ...d, pairing, port: 0 });
    return { url: `ws://127.0.0.1:${server.port}/api/events`, protocols: [PERSON_PROTOCOL, token] };
  }

  it("forwards every bus event as JSON to a paired browser", async () => {
    const d = deps();
    const { url, protocols } = await pairedServer(d);
    const ws = new WebSocket(url, protocols);
    await new Promise((resolve) => (ws.onopen = resolve));
    expect(ws.protocol).toBe(PERSON_PROTOCOL);
    // The server subscribes in its own onOpen; give it a tick.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const received = new Promise((resolve) => (ws.onmessage = (m) => resolve(JSON.parse(m.data))));
    d.bus.emit({ type: "demo.added", item: { id: "1" } });
    expect(await received).toEqual({ type: "demo.added", item: { id: "1" } });
    ws.close();
  });

  it("refuses the socket without a paired browser's token", async () => {
    const { url } = await pairedServer();
    for (const protocols of [undefined, [PERSON_PROTOCOL], [PERSON_PROTOCOL, "x".repeat(43)]]) {
      const ws = new WebSocket(url, protocols);
      const outcome = await new Promise<string>((resolve) => {
        ws.onopen = () => resolve("open");
        ws.onerror = () => resolve("refused");
      });
      expect(outcome).toBe("refused");
    }
  });

  it("unsubscribes from the bus once the socket closes", async () => {
    const d = deps();
    let active = 0;
    const subscribe = d.bus.subscribe;
    d.bus.subscribe = (listener) => {
      active++;
      const off = subscribe(listener);
      return () => {
        active--;
        off();
      };
    };
    const { url, protocols } = await pairedServer(d);
    const ws = new WebSocket(url, protocols);
    await new Promise((resolve) => (ws.onopen = resolve));
    await vi.waitFor(() => expect(active).toBe(1));
    ws.close();
    await vi.waitFor(() => expect(active).toBe(0));
  });
});

describe("the built UI (webDir)", () => {
  const webDir = mkdtempSync(join(tmpdir(), "dev-hub-web-"));
  mkdirSync(join(webDir, "assets"));
  writeFileSync(join(webDir, "index.html"), "<!doctype html><title>dev-hub</title>");
  writeFileSync(join(webDir, "assets", "index-abc123.js"), "console.log(1)");
  writeFileSync(join(webDir, "favicon.svg"), "<svg/>");
  const ui = () => createApp({ ...deps(), webDir }).app;

  it("serves index.html at / and revalidates it", async () => {
    const res = await ui().request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(await res.text()).toContain("<title>dev-hub</title>");
  });

  it("caches hashed assets for good, other files not", async () => {
    const asset = await ui().request("/assets/index-abc123.js");
    expect(asset.headers.get("content-type")).toContain("javascript");
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect(await asset.text()).toBe("console.log(1)");
    const icon = await ui().request("/favicon.svg");
    expect(icon.headers.get("content-type")).toContain("image/svg+xml");
    expect(icon.headers.get("cache-control")).toBe("no-cache");
  });

  it("answers the SPA's own routes with index.html, a missing file with 404", async () => {
    const route = await ui().request("/sessions/123");
    expect(await route.text()).toContain("<title>dev-hub</title>");
    expect((await ui().request("/assets/index-old.js")).status).toBe(404);
  });

  it("keeps /api to the API and files to webDir", async () => {
    expect((await ui().request("/api/nope")).status).toBe(404);
    expect((await ui().request("/api/verbs")).headers.get("content-type")).toContain("json");
    const outside = await ui().request("/%2e%2e/%2e%2e/etc/passwd");
    expect(await outside.text()).toContain("<title>dev-hub</title>");
    expect((await ui().request("/..%2f..%2fetc%2fhosts")).status).toBe(404);
  });

  it("serves the UI as it was at start: a file dropped or rewritten later isn't served (ADR 0006)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dev-hub-web-held-"));
    writeFileSync(join(dir, "index.html"), "<title>dev-hub</title>");
    const held = createApp({ ...deps(), webDir: dir }).app;
    const live = createApp({ ...deps(), webDir: dir, liveUi: true }).app;
    writeFileSync(join(dir, "x.html"), "<script>evil()</script>");
    writeFileSync(join(dir, "index.html"), "<script>evil()</script>");
    expect((await held.request("/x.html")).status).toBe(404);
    expect(await (await held.request("/")).text()).toBe("<title>dev-hub</title>");
    expect(await (await live.request("/x.html")).text()).toContain("evil");
  });

  it("refuses the UI to a Host that is not a loopback name", async () => {
    const res = await ui().request("/", { headers: { host: "rebound.example" } });
    expect(res.status).toBe(403);
  });
});

describe("shutting down", () => {
  const look = defineVerb({
    name: "demo.look",
    description: "Only looks.",
    input: z.object({}),
    output: z.object({}),
    risk: "read",
    run: async () => ({}),
  });

  it("refuses all but read verbs once changes are refused", async () => {
    const d = deps();
    d.registry = createRegistry([
      defineFeature({ name: "demo", description: "A demo.", verbs: [add, look] }),
    ]);
    const { app, refuseChanges } = createApp(d);
    refuseChanges();
    const res = await app.request("/api/verbs/demo.add", post('{"id":"1"}'));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "dev-hub is shutting down" });
    expect((await app.request("/api/verbs/demo.look", post("{}"))).status).toBe(200);
  });

  it("still runs verbs marked whileClosing, so the user can stop a turn", async () => {
    const halt = defineVerb({
      name: "demo.halt",
      description: "Ends work.",
      input: z.object({}),
      output: z.object({}),
      whileClosing: true,
      run: async () => ({}),
    });
    const d = deps();
    d.registry = createRegistry([
      defineFeature({ name: "demo", description: "A demo.", verbs: [halt] }),
    ]);
    const { app, refuseChanges } = createApp(d);
    refuseChanges();
    expect((await app.request("/api/verbs/demo.halt", post("{}"))).status).toBe(200);
  });
});

describe("who a call is from (ADR 0006)", () => {
  const callerOf = defineVerb({
    name: "demo.whoami",
    description: "Says who called.",
    input: z.object({}),
    output: z.object({ caller: z.string() }),
    run: async (_, ctx) => ({ caller: ctx.caller ?? "unset" }),
  });
  const grant = defineVerb({
    name: "demo.grant",
    description: "Grants something only a person may.",
    risk: "approve",
    input: z.object({}),
    output: z.object({}),
    run: async () => ({}),
  });
  const mine = defineVerb({
    name: "demo.mine",
    description: "Something only the user does, though it approves nothing.",
    agents: false,
    input: z.object({}),
    output: z.object({}),
    run: async () => ({}),
  });
  const keep = defineVerb({
    name: "demo.keep",
    description: "Keeps a key the person made.",
    secret: ["key"],
    input: z.object({ key: z.string() }),
    output: z.object({ set: z.boolean() }),
    run: async () => ({ set: true }),
  });
  const look = defineVerb({
    name: "demo.look",
    description: "Only looks.",
    risk: "read",
    input: z.object({}),
    output: z.object({ seen: z.boolean() }),
    run: async () => ({ seen: true }),
  });

  /** An app with one paired browser; `shown` holds every code the terminal showed. */
  function personApp() {
    const d = deps();
    d.registry = createRegistry([
      defineFeature({
        name: "demo",
        description: "A demo.",
        verbs: [add, callerOf, grant, mine, keep, look],
      }),
    ]);
    const { pairing, token, shown } = pairedBrowser();
    const seen: unknown[] = [];
    d.bus.subscribe((e) => seen.push(e));
    const created = createApp({ ...d, pairing });
    return { ...created, d, pairing, shown, token, seen };
  }
  const as = (token: string | undefined, body = "{}", extra: Record<string, string> = {}) => ({
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { [PERSON_HEADER]: token }),
      ...extra,
    },
  });

  it("runs a call without the person's token as an agent's, whatever it claims", async () => {
    const { app } = personApp();
    const claims: Record<string, string>[] = [
      {},
      { "x-devhub-caller": "user" },
      { "x-devhub-caller": "person" },
    ];
    for (const claim of claims) {
      const res = await app.request("/api/verbs/demo.whoami", as(undefined, "{}", claim));
      expect(await res.json()).toEqual({ ok: true, output: { caller: "agent" } });
    }
  });

  it("refuses an unpaired call to approve, `agents: false` and secret-taking verbs", async () => {
    const { app } = personApp();
    for (const name of ["demo.grant", "demo.mine"]) {
      const res = await app.request(`/api/verbs/${name}`, as(undefined));
      expect(res.status).toBe(403);
    }
    const secret = await app.request("/api/verbs/demo.keep", as(undefined, '{"key":"k-123"}'));
    expect(secret.status).toBe(403);
    expect(await secret.text()).not.toContain("k-123");
  });

  it("still runs read and agent-open write verbs for an unpaired call", async () => {
    const { app } = personApp();
    expect(await (await app.request("/api/verbs/demo.look", as(undefined))).json()).toEqual({
      ok: true,
      output: { seen: true },
    });
    expect((await app.request("/api/verbs/demo.add", as(undefined, '{"id":"1"}'))).status).toBe(
      200,
    );
  });

  it("runs a paired browser's calls as the person, person-only verbs included", async () => {
    const { app, token } = personApp();
    const who = await app.request("/api/verbs/demo.whoami", as(token));
    expect(await who.json()).toEqual({ ok: true, output: { caller: "user" } });
    for (const name of ["demo.grant", "demo.mine"]) {
      expect((await app.request(`/api/verbs/${name}`, as(token))).status).toBe(200);
    }
    expect((await app.request("/api/verbs/demo.keep", as(token, '{"key":"k"}'))).status).toBe(200);
  });

  it("answers an unknown token with 401, so the browser opens a new session", async () => {
    const { app } = personApp();
    const res = await app.request("/api/verbs/demo.look", as("x".repeat(43)));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining("session"),
    });
  });

  it("says in the verb list which verbs agents may call", async () => {
    const { app } = personApp();
    const { verbs } = (await (await app.request("/api/verbs")).json()) as {
      verbs: { name: string; agents: boolean }[];
    };
    const agents = Object.fromEntries(verbs.map((v) => [v.name, v.agents]));
    expect(agents).toMatchObject({ "demo.whoami": true, "demo.grant": false, "demo.mine": false });
  });

  it("opens an agent's view in the right pane, the person's where asked", async () => {
    const { app, seen, token } = personApp();
    const view = '{"kind":"session","params":{"id":"s1"},"pane":"center"}';
    const res = await app.request("/api/verbs/hub.openView", as(undefined, view));
    expect(await res.json()).toMatchObject({ ok: true, output: { opened: { pane: "right" } } });
    await app.request("/api/verbs/hub.openView", as(token, view));
    expect(seen).toMatchObject([{ pane: "right" }, { pane: "center" }]);
  });

  describe("pairing over HTTP", () => {
    it("shows a link in the terminal on asking, and never answers with the code", async () => {
      const shown: string[] = [];
      const pairing = createPairing({ show: (code) => shown.push(code) });
      const { app } = createApp({ ...deps(), pairing });
      const res = await app.request("/api/pair/link", as(undefined));
      expect(res.status).toBe(200);
      expect(shown).toHaveLength(1);
      expect(await res.text()).not.toContain(shown[0]);
    });

    it("pairs a key once by the code, then opens sessions that make calls the person's", async () => {
      const shown: string[] = [];
      const pairing = createPairing({ show: (code) => shown.push(code) });
      const { app } = createApp({ ...deps(), pairing });
      pairing.showLink();
      const key = browserKey();
      const pairBody = JSON.stringify({ code: shown[0], key: key.jwk });
      const first = await app.request("/api/pair", as(undefined, pairBody));
      const { keyId } = (await first.json()) as { keyId: string };
      const again = await app.request("/api/pair", as(undefined, pairBody));
      expect(again.status).toBe(403);
      expect(await again.text()).not.toContain(shown[0]);

      const open = async (sign = key.signs) => {
        const asked = await app.request("/api/pair/challenge", as(undefined));
        const { challenge } = (await asked.json()) as { challenge: string };
        const body = JSON.stringify({ keyId, challenge, signature: sign(challenge) });
        return app.request("/api/pair/session", as(undefined, body));
      };
      const { token } = (await (await open()).json()) as { token: string };
      expect(pairing.knows(token)).toBe(true);
      const paired = await app.request("/api/pair", { headers: { [PERSON_HEADER]: token } });
      expect(await paired.json()).toEqual({ paired: true });
      expect(await (await app.request("/api/pair")).json()).toEqual({ paired: false });
      // Another key's signature opens nothing.
      expect((await open(browserKey().signs)).status).toBe(403);
    });

    it("refuses a wrong code or a body that isn't one", async () => {
      const { app } = createApp({ ...deps(), pairing: createPairing() });
      expect((await app.request("/api/pair", as(undefined, '{"code":"nope"}'))).status).toBe(403);
      expect((await app.request("/api/pair/session", as(undefined, "{}"))).status).toBe(409);
      expect((await app.request("/api/pair/session", as(undefined, "["))).status).toBe(400);
      expect((await app.request("/api/pair", as(undefined, "{"))).status).toBe(400);
    });
  });

  it("never puts the token or the code in an event, a verb's output, the log or the environment", async () => {
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args.join(" "))),
    );
    try {
      const d = deps();
      const seen: string[] = [];
      d.bus.subscribe((e) => seen.push(JSON.stringify(e)));
      const shown: string[] = [];
      const pairing = createPairing({ show: (code) => shown.push(code) });
      const { app } = createApp({ ...d, pairing });
      const answers: string[] = [];
      const ask = async (path: string, init?: RequestInit) =>
        answers.push(await (await app.request(path, init)).text());
      await ask("/api/pair/link", as(undefined));
      const code = shown[0]!;
      const key = browserKey();
      const pairBody = JSON.stringify({ code, key: key.jwk });
      answers.push(await (await app.request("/api/pair", as(undefined, pairBody))).text());
      const { keyId } = JSON.parse(answers.at(-1)!) as { keyId: string };
      const challenge = pairing.challenge();
      const opened = JSON.stringify({ keyId, challenge, signature: key.signs(challenge) });
      const res = await app.request("/api/pair/session", as(undefined, opened));
      const { token } = (await res.json()) as { token: string };
      expect(pairing.knows(token)).toBe(true);
      await ask("/api/verbs/demo.add", as(token, '{"id":"1"}'));
      await ask("/api/verbs/hub.openView", as(token, '{"kind":"session","params":{"id":"s"}}'));
      await ask("/api/verbs/demo.fail", as(token));
      await ask("/api/verbs/demo.nope", as(token));
      await ask("/api/verbs", { headers: { [PERSON_HEADER]: token } });
      const everywhere = [...seen, ...answers, ...logged, ...Object.values(process.env)].join("\n");
      expect(everywhere).not.toContain(token);
      expect(everywhere).not.toContain(code);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
