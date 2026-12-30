// The HTTP and WebSocket transport (P4). It adds no behaviour of its own:
// every action route looks a verb up in the registry, parses the input with
// the verb's schema, runs it and returns the output. The browser, and later
// the CLI and MCP server, read the verb list from `GET /api/verbs`.
//
//   GET  /api/verbs        verbs with name, description, input/output JSON schema
//   POST /api/verbs/:name  { ok: true, output } | { ok: false, error }
//   GET  /api/events       WebSocket; every bus event as one JSON message
//   GET  /api/appearance.css  the appearance as CSS (hub.appearance), for index.html's head
//   GET  /api/fonts/<key>.woff2  a bundled font's file, for the appearance
//   GET  /api/pair         { paired }: whether the token sent is a paired browser's
//   POST /api/pair/link    shows a pairing link in the server's own terminal
//   POST /api/pair         { code, key } -> { keyId }: a pairing code pairs a browser's key, once
//   POST /api/pair/challenge  -> { challenge }: one-time, for a paired key to sign
//   POST /api/pair/session { keyId, challenge, signature } -> { token }: this process's session
//   GET  /*                the built UI from `webDir`, when given (pnpm start)
//
// Who calls (ADR 0006): a call is the person's only when it carries a session
// token a paired browser opened (`x-devhub-person`; on the socket, a subprotocol). Every
// other call is an agent's: sessions have a shell, so anything else they can
// send (a header, an input) proves nothing.

import { createReadStream, readdirSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { getMimeType } from "hono/utils/mime";
import { z } from "zod";
import { appearanceCss } from "./appearance/css.ts";
import { resolveAppearance } from "./appearance/derive.ts";
import { FACE_BY_KEY } from "./appearance/fonts.ts";
import type { Appearance } from "./appearance/document.ts";
import { createVerbContext, redactError, runVerb } from "./context.ts";
import type { EventBus } from "./events.ts";
import type { Registry } from "./registry.ts";
import { redact, secretValues } from "./secrets.ts";
import { agentAnswer, agentRefusal, VerbFailure, type VerbRisk } from "./verbs.ts";
import type { DatabaseSync } from "./storage.ts";
import { createPairing, PERSON_HEADER, PERSON_PROTOCOL, type Pairing } from "./pairing.ts";

export {
  createPairing,
  PERSON_HEADER,
  PERSON_PROTOCOL,
  SESSION_MESSAGE,
  type Pairing,
  type PublicJwk,
} from "./pairing.ts";

// For the composition root, which opens the hub's secret store; features get `ctx.secrets`.
export { openSecretBackend, type SecretBackend } from "./secrets.ts";

export const DEFAULT_PORT = 5274;

// dev-hub is local-only: it listens on loopback, and every route (verbs and
// the event socket) refuses a request unless
// - its Host names a loopback host. A page whose domain an attacker rebinds to
//   127.0.0.1 is same-origin with the server but still sends its own domain as
//   Host (DNS rebinding). Any port: only a client already on this machine can
//   send a loopback Host, and the Vite dev proxy (5273) passes the browser's on.
// - its Origin, when sent, is a loopback origin, so a page from another site
//   can neither call a verb nor open the event socket (which has no CORS).
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLocalUrl(url: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Host (from the header, else the URL) and Origin both name a loopback host. */
export function isLocalRequest(request: Request): boolean {
  const host = request.headers.get("host");
  if (!isLocalUrl(host ? `http://${host}` : request.url)) return false;
  const origin = request.headers.get("origin");
  if (origin === null) return true; // No Origin: not a browser (CLI, tests).
  // A browser page may call dev-hub only from dev-hub's own origin: another
  // local app (e.g. a dev server on localhost:3000) must not drive sessions.
  try {
    return isLocalUrl(origin) && new URL(origin).host === host;
  } catch {
    return false;
  }
}

export type ServerDeps = {
  registry: Registry;
  db: DatabaseSync;
  bus: EventBus;
  /** The paired browsers (ADR 0006); by default none, in memory, showing codes nowhere. */
  pairing?: Pairing;
  /**
   * The built UI (web/dist) to serve next to the API: files as they are, any
   * other path without an extension as index.html (the SPA's own routes).
   */
  webDir?: string;
  /** Read the UI from disk on each request, not once at start: the scratch tools only. */
  liveUi?: boolean;
};

/**
 * A verb call's header asking for the agent's reply (`agent`): the verb's
 * `agentReply`, not its whole output. `devhub mcp` sends it (cli/client.ts
 * spells the same name).
 */
export const REPLY_HEADER = "x-devhub-reply";

export type VerbInfo = {
  name: string;
  description: string;
  /** What calling it can do; agents never get "approve" verbs. */
  risk: VerbRisk;
  /** Whether agents may call it: false for approve and `agents: false` verbs. */
  agents: boolean;
  /** The input fields that carry a secret: a client keeps them off command lines and out of logs. */
  secret: string[];
  input: unknown;
  output: unknown;
};

export type VerbResult<O = unknown> = { ok: true; output: O } | { ok: false; error: string };

export function describeVerbs(registry: Registry): VerbInfo[] {
  return [...registry.verbs.values()].map((verb) => ({
    name: verb.name,
    description: verb.description,
    risk: verb.risk ?? "write",
    agents: agentRefusal(verb) === undefined,
    secret: [...(verb.secret ?? [])],
    input: z.toJSONSchema(verb.input),
    output: z.toJSONSchema(verb.output),
  }));
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The Hono app plus the hook that attaches its WebSocket to a Node server. */
/** The tokens a WebSocket upgrade offers as subprotocols, after `devhub`. */
function offeredTokens(header: string | undefined): string[] {
  const offered = (header ?? "").split(",").map((p) => p.trim());
  return offered[0] === PERSON_PROTOCOL ? offered.slice(1) : [];
}

export function createApp({
  registry,
  db,
  bus,
  webDir,
  liveUi = false,
  pairing = createPairing(),
}: ServerDeps) {
  const app = new Hono();
  // Set on shutdown: only "read" and `whileClosing` verbs (stop, interrupt,
  // answer) still run, so no new turn starts but the user can end one.
  let closing = false;
  const nodeWs = createNodeWebSocket({ app });
  const userCtx = createVerbContext({ registry, db, bus });
  const agentCtx = userCtx.as!("agent");

  app.use("*", async (c, next) => {
    if (!isLocalRequest(c.req.raw)) return c.text("forbidden host or origin", 403);
    await next();
  });

  app.get("/api/pair", (c) => c.json({ paired: pairing.knows(c.req.header(PERSON_HEADER)) }));
  // Shows the link only in the server's terminal: the answer never carries the code.
  app.post("/api/pair/link", (c) => {
    pairing.showLink();
    return c.json({ ok: true });
  });
  /** The JSON body as an object, or undefined when it isn't one. */
  const body = async (c: { req: { json: () => Promise<unknown> } }) => {
    try {
      const value = await c.req.json();
      return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    } catch {
      return undefined;
    }
  };
  app.post("/api/pair", async (c) => {
    const input = await body(c);
    if (!input) return c.json({ ok: false, error: "the body must be JSON" }, 400);
    const keyId = pairing.pair(input.code, input.key, c.req.header("user-agent") ?? "");
    if (!keyId) {
      const error = "that pairing link was used already or has expired; ask for a new one";
      return c.json({ ok: false, error }, 403);
    }
    return c.json({ ok: true, keyId });
  });
  app.post("/api/pair/challenge", (c) => c.json({ ok: true, challenge: pairing.challenge() }));
  app.post("/api/pair/session", async (c) => {
    const input = await body(c);
    if (!input) return c.json({ ok: false, error: "the body must be JSON" }, 400);
    const opened = pairing.session(input.keyId, input.challenge, input.signature);
    if (opened.ok) return c.json({ ok: true, token: opened.token });
    // 409: ask for a new challenge and sign again; 403: this browser's key isn't paired.
    if (opened.refused === "challenge") {
      return c.json({ ok: false, error: "that challenge has expired or was used" }, 409);
    }
    return c.json({ ok: false, error: "this browser isn't paired with dev-hub" }, 403);
  });

  // The appearance as a stylesheet (docs/specs/appearance.md 6), linked from
  // index.html's head so the first paint, the pairing screen included, is in
  // it. It holds no secret, so it needs no pairing: the read verb's document,
  // written by core's one CSS writer.
  app.get("/api/appearance.css", async (c) => {
    // Only dev-hub's own page: a stylesheet another site links would tell it
    // dev-hub runs, and the person's fonts and colours (found in review).
    const site = c.req.header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin" && site !== "none") {
      return c.text("dev-hub's own pages only", 403);
    }
    const verb = registry.verbs.get("hub.appearance");
    const out = verb ? ((await verb.run({}, agentCtx)) as { appearance: Appearance }) : undefined;
    return c.body(appearanceCss(resolveAppearance(out?.appearance)), 200, {
      "content-type": "text/css; charset=utf-8",
      "cache-control": "no-cache",
    });
  });

  // The bundled fonts the appearance names (docs/specs/appearance.md 4): a
  // fixed list of files dev-hub ships, by key; nothing a caller names is read.
  app.get("/api/fonts/:file", async (c) => {
    const site = c.req.header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin" && site !== "none") {
      return c.text("dev-hub's own pages only", 403);
    }
    const key = /^([a-z0-9-]+)\.woff2$/.exec(c.req.param("file"))?.[1];
    const face = key ? FACE_BY_KEY.get(key) : undefined;
    if (!face) return c.notFound();
    const bytes = await readFile(fileURLToPath(import.meta.resolve(face.module)));
    return c.body(new Uint8Array(bytes), 200, {
      "content-type": "font/woff2",
      "cache-control": "public, max-age=86400",
    });
  });

  // Core's file store (docs/specs/files.md, ADR 0003 item 7): an image or video
  // a running feature keeps, by its random id, which is the capability. A
  // page's frame (an opaque origin) loads it with no pairing header and as a
  // cross-site request, so neither is asked for. Ranges let a video seek. It
  // never redirects: a CSP checks paths only until a redirect.
  app.get("/api/files/:id", (c) => {
    const file = registry.files?.served(c.req.param("id"));
    if (!file || !registry.features.has(file.feature)) return c.notFound();
    const range = byteRange(c.req.header("range"), file.size);
    const headers: Record<string, string> = {
      "content-type": file.type,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": "inline",
      "cache-control": "private, max-age=31536000, immutable",
      "accept-ranges": "bytes",
    };
    if (range === "unsatisfiable") {
      return c.body(null, 416, { ...headers, "content-range": `bytes */${file.size}` });
    }
    const [start, end] = range ?? [0, file.size - 1];
    headers["content-length"] = String(end - start + 1);
    if (range) headers["content-range"] = `bytes ${start}-${end}/${file.size}`;
    const status = range ? 206 : 200;
    if (c.req.method === "HEAD") return c.body(null, status, headers);
    const stream = Readable.toWeb(createReadStream(file.path, { start, end }));
    return c.body(stream as ReadableStream<Uint8Array>, status, headers);
  });

  // Described at each request: the verbs change as the user switches features.
  app.get("/api/verbs", (c) => c.json({ verbs: describeVerbs(registry) }));

  app.post("/api/verbs/:name", async (c) => {
    const name = c.req.param("name");
    const verb = registry.verbs.get(name);
    if (!verb) return c.json<VerbResult>({ ok: false, error: `no verb "${name}"` }, 404);
    if (closing && verb.risk !== "read" && !verb.whileClosing) {
      return c.json<VerbResult>({ ok: false, error: "dev-hub is shutting down" }, 503);
    }
    const token = c.req.header(PERSON_HEADER);
    if (token !== undefined && !pairing.knows(token)) {
      const error = "this browser's dev-hub session ended (dev-hub restarted?); open a new one";
      return c.json<VerbResult>({ ok: false, error }, 401);
    }
    const ctx = token === undefined ? agentCtx : userCtx;
    const refused = ctx.caller === "agent" ? agentRefusal(verb) : undefined;
    if (refused) return c.json<VerbResult>({ ok: false, error: refused }, 403);

    if (!c.req.header("content-type")?.startsWith("application/json")) {
      return c.json<VerbResult>({ ok: false, error: "send the input as application/json" }, 415);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<VerbResult>({ ok: false, error: "the body must be JSON" }, 400);
    }
    // A secret input's value never goes back out: not in an answer, an event or the log.
    const input = verb.input.safeParse(body);
    const hide = secretValues(verb, body, input.data);
    if (!input.success) {
      const error = redact(z.prettifyError(input.error), hide);
      return c.json<VerbResult>({ ok: false, error }, 400);
    }

    try {
      const output = await runVerb(registry, verb, input.data, ctx, hide);
      // `devhub mcp` asks for what an agent's tool call gets back; the UI and the CLI get it all.
      const short = c.req.header(REPLY_HEADER) === "agent";
      return c.json<VerbResult>({
        ok: true,
        output: short ? redact(agentAnswer(verb, output, input.data), hide) : output,
      });
    } catch (thrown) {
      const error = redactError(thrown, hide);
      if (error instanceof VerbFailure)
        return c.json<VerbResult>({ ok: false, error: error.message }, 422);
      console.error(`verb "${name}" failed`, error);
      return c.json<VerbResult>({ ok: false, error: message(error) }, 500);
    }
  });

  // Only a paired browser hears events; it offers ["devhub", token], and the server picks "devhub".
  app.get("/api/events", async (c, next) => {
    const offered = offeredTokens(c.req.header("sec-websocket-protocol"));
    if (!offered.some((token) => pairing.knows(token))) return c.text("pair this browser", 401);
    await next();
  });
  app.get(
    "/api/events",
    nodeWs.upgradeWebSocket(() => {
      let unsubscribe = () => {};
      return {
        onOpen(_event, ws) {
          unsubscribe = bus.subscribe((event) => ws.send(JSON.stringify(event)));
        },
        onClose() {
          unsubscribe();
        },
      };
    }),
  );

  if (webDir) serveUi(app, webDir, liveUi);

  /** Ends every open event socket, so the HTTP server can close. */
  const closeSockets = () => {
    for (const socket of nodeWs.wss.clients) socket.terminate();
  };

  return {
    app,
    injectWebSocket: nodeWs.injectWebSocket.bind(nodeWs),
    closeSockets,
    /** Refuses every verb but "read" and `whileClosing` ones from now on (shutdown has begun). */
    refuseChanges: () => void (closing = true),
  };
}

/**
 * Serves the built UI. Vite names everything under assets/ by content hash,
 * so those are cached for good; anything else (index.html) is revalidated.
 *
 * By default the UI is read once, at start: every script dev-hub's origin
 * runs can use the paired browser's key (ADR 0006), so a file a session drops
 * into web/dist, or an asset it rewrites, is never served by this process.
 * `liveUi` reads each request from disk instead (the scratch tools, so a
 * rebuild shows on reload).
 */
function serveUi(app: Hono, webDir: string, liveUi: boolean) {
  const root = resolve(webDir);
  const held = liveUi ? undefined : readTree(root);
  const read = async (file: string) =>
    held ? held.get(file) : await readFile(file).catch(() => undefined);
  const send = (path: string, bytes: Uint8Array, immutable: boolean) =>
    new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": getMimeType(path) ?? "application/octet-stream",
        "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      },
    });

  app.get("*", async (c) => {
    const path = c.req.path;
    if (path === "/api" || path.startsWith("/api/")) return c.notFound();
    let file: string;
    try {
      file = resolve(root, `.${decodeURIComponent(path)}`);
    } catch {
      return c.notFound();
    }
    if (file !== root && !file.startsWith(root + sep)) return c.notFound();
    const found = held ? held.has(file) : (await stat(file).catch(() => undefined))?.isFile();
    const bytes = found ? await read(file) : undefined;
    if (bytes) return send(file, bytes, path.startsWith("/assets/"));
    // A missing file (a stale hashed asset) is a 404, not the page.
    if (extname(path) !== "") return c.notFound();
    const index = await read(join(root, "index.html"));
    return index ? send("index.html", index, false) : c.notFound();
  });
}

/** Every file under `root`, read now, by its absolute path. */
function readTree(root: string): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(path, readFileSync(path));
  }
  return files;
}

export type RunningServer = {
  port: number;
  /** Refuses new changes (any verb but "read" and `whileClosing` ones); the event socket stays open. */
  refuseChanges: () => void;
  close: () => Promise<void>;
};

type Listening = ReturnType<typeof serve>;

/** Listens on `hostname`:`port`; rejects with the listen error. */
function listen(fetch: Hono["fetch"], hostname: string, port: number): Promise<Listening> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch, port, hostname }, () => resolve(server));
    server.once("error", reject);
  });
}

/**
 * Serves the app on 127.0.0.1:`port` (0 picks a free one) and on [::1] at the
 * same port, so no other process can answer `localhost` there: a browser may
 * reach localhost over either, and whoever answers gets the browser's calls
 * (ADR 0006). Refuses to start when [::1] is taken; goes on with 127.0.0.1
 * alone where the machine has no IPv6 loopback. Resolves once listening.
 */
export async function startServer(deps: ServerDeps & { port?: number }): Promise<RunningServer> {
  const { app, injectWebSocket, closeSockets, refuseChanges } = createApp(deps);
  const v4 = await listen(app.fetch, "127.0.0.1", deps.port ?? DEFAULT_PORT);
  const port = (v4.address() as AddressInfo).port;
  const servers = [v4];
  try {
    servers.push(await listen(app.fetch, "::1", port));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EADDRNOTAVAIL" && code !== "EAFNOSUPPORT") {
      await new Promise((done) => v4.close(done));
      throw new Error(
        `another process listens on [::1]:${port} (localhost): stop it, it would get your browser's calls`,
        { cause: error },
      );
    }
  }
  for (const server of servers) injectWebSocket(server);
  return {
    port,
    refuseChanges,
    close: async () => {
      closeSockets();
      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((done) => {
              if ("closeAllConnections" in server) server.closeAllConnections();
              server.close(() => done());
            }),
        ),
      );
    },
  };
}

/**
 * A request's one byte range (`bytes=a-b`, `bytes=a-`, `bytes=-n`) as inclusive
 * offsets; null for none or a form it doesn't take (several ranges, an end
 * before the start: the whole file is sent), "unsatisfiable" for one outside
 * the file.
 */
export function byteRange(
  header: string | undefined,
  size: number,
): [number, number] | null | "unsatisfiable" {
  const m = header ? /^bytes=(\d*)-(\d*)$/i.exec(header.trim()) : null;
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    const n = Number(m[2]);
    return n === 0 || size === 0 ? "unsatisfiable" : [Math.max(0, size - n), size - 1];
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  // An end before the start isn't a valid range: ignored, so the whole file (RFC 9110 14.2).
  if (m[2] !== "" && Number(m[2]) < start) return null;
  return start >= size ? "unsatisfiable" : [start, end];
}
