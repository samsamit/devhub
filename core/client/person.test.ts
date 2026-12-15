// @vitest-environment happy-dom
import { createPublicKey, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { callVerb } from "./call-verb.ts";
import { connectEvents } from "./events.ts";
import {
  askForPairingLink,
  isPaired,
  onUnpaired,
  pairFromLink,
  personSession,
  useKeyStore,
  type SavedKey,
} from "./person.ts";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** A key store in memory, as IndexedDB keeps one. */
function memoryStore() {
  let saved: SavedKey | undefined;
  return {
    get: async () => saved,
    set: async (s: SavedKey) => void (saved = s),
    saved: () => saved,
  };
}

/** The server's side of pairing and sessions, checking signatures as core/pairing.ts does. */
function fakeServer() {
  let key: JsonWebKey | undefined;
  let sessions = 0;
  let stale = 0;
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const body = init?.body ? JSON.parse(init.body as string) : {};
    if (url === "/api/pair") {
      if (body.code !== "good") return json(403, { ok: false, error: "used" });
      key = body.key;
      return json(200, { ok: true, keyId: "k1" });
    }
    if (url === "/api/pair/challenge")
      return json(200, { ok: true, challenge: `c${calls.length}` });
    if (url === "/api/pair/session") {
      if (stale > 0) {
        stale -= 1;
        return json(409, { ok: false, error: "stale" });
      }
      const valid =
        key !== undefined &&
        body.keyId === "k1" &&
        verify(
          "sha256",
          Buffer.from(`dev-hub session ${body.challenge}`),
          { key: createPublicKey({ key: key as never, format: "jwk" }), dsaEncoding: "ieee-p1363" },
          Buffer.from(body.signature, "base64url"),
        );
      if (!valid) return json(403, { ok: false });
      sessions += 1;
      return json(200, { ok: true, token: `session-${sessions}` });
    }
    return json(200, { ok: true, output: {} });
  };
  return {
    fetchImpl: fetchImpl as typeof fetch,
    calls,
    forget: () => (key = undefined),
    staleNext: (n = 1) => (stale = n),
    sessions: () => sessions,
  };
}

let store: ReturnType<typeof memoryStore>;
beforeEach(() => {
  store = memoryStore();
  useKeyStore(store);
});
afterEach(() => history.replaceState(null, "", "/"));

describe("pairing a browser from the terminal's link", () => {
  it("doesn't spend the code when this browser can't keep a key", async () => {
    useKeyStore({
      get: async () => undefined,
      set: async () => {
        throw new Error("no IndexedDB");
      },
    });
    const server = fakeServer();
    history.replaceState(null, "", "/#pair=good");
    await expect(pairFromLink(server.fetchImpl)).rejects.toThrow("no IndexedDB");
    expect(server.calls).toEqual([]);
  });

  it("registers a new key with the link's code and strips the code from the address", async () => {
    const server = fakeServer();
    history.replaceState(null, "", "/#pair=good");
    expect(await pairFromLink(server.fetchImpl)).toBe("paired");
    const sent = JSON.parse(server.calls[0]!.init!.body as string);
    expect(sent).toMatchObject({ code: "good", key: { kty: "EC", crv: "P-256" } });
    expect(sent.key.d).toBeUndefined();
    expect(store.saved()?.keyId).toBe("k1");
    expect(store.saved()?.keys.privateKey.extractable).toBe(false);
    expect(location.hash).toBe("");
  });

  it("says when the link was spent, and strips it all the same", async () => {
    history.replaceState(null, "", "/#pair=used");
    expect(await pairFromLink(fakeServer().fetchImpl)).toBe("spent");
    expect(store.saved()?.keyId).toBe("");
    expect(await isPaired(fakeServer().fetchImpl)).toBe(false);
    expect(location.hash).toBe("");
  });

  it("keeps the key it paired before when a later link was spent", async () => {
    const server = fakeServer();
    history.replaceState(null, "", "/#pair=good");
    await pairFromLink(server.fetchImpl);
    const first = store.saved();
    history.replaceState(null, "", "/#pair=used");
    expect(await pairFromLink(server.fetchImpl)).toBe("spent");
    expect(store.saved()).toBe(first);
  });

  it("does nothing without a pairing link", async () => {
    const fetchImpl = vi.fn();
    expect(await pairFromLink(fetchImpl as unknown as typeof fetch)).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("a paired browser's sessions", () => {
  async function paired() {
    const server = fakeServer();
    history.replaceState(null, "", "/#pair=good");
    await pairFromLink(server.fetchImpl);
    return server;
  }

  it("opens a session by signing the server's challenge, and is paired", async () => {
    const server = await paired();
    expect(await isPaired(server.fetchImpl)).toBe(true);
    expect(await personSession()).toBe("session-1");
  });

  it("isn't paired without a key, and says so when the server no longer knows it", async () => {
    const server = fakeServer();
    expect(await isPaired(server.fetchImpl)).toBe(false);
    const known = await paired();
    known.forget();
    const unpaired = vi.fn();
    const off = onUnpaired(unpaired);
    expect(await personSession({ fresh: true, fetchImpl: known.fetchImpl })).toBeNull();
    expect(unpaired).toHaveBeenCalledOnce();
    off();
  });

  it("sends the session's token with verb calls, and opens a new one on a 401", async () => {
    const server = await paired();
    const tokens: (string | undefined)[] = [];
    let forgotten = true;
    const fetchImpl = async (url: string, init?: RequestInit) => {
      if (!url.startsWith("/api/verbs/")) return server.fetchImpl(url, init);
      const token = (init!.headers as Record<string, string>)["x-devhub-person"];
      tokens.push(token);
      if (token === "session-1" && forgotten) {
        forgotten = false;
        return json(401, { ok: false, error: "session ended" });
      }
      return json(200, { ok: true, output: { done: true } });
    };
    expect(await callVerb("demo.do", {}, fetchImpl as typeof fetch)).toEqual({ done: true });
    expect(tokens).toEqual(["session-1", "session-2"]);
  });

  it("signs a new challenge once when the first went stale (a restart between the two)", async () => {
    const server = await paired();
    server.staleNext(1);
    expect(await personSession({ fresh: true, fetchImpl: server.fetchImpl })).toBe("session-1");
    server.staleNext(2);
    await expect(personSession({ fresh: true, fetchImpl: server.fetchImpl })).rejects.toThrow(
      "409",
    );
  });

  it("never sends a paired tab's call without its session, once the server forgot its key", async () => {
    const server = await paired();
    await isPaired(server.fetchImpl);
    server.forget();
    const sent: RequestInit[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      if (!url.startsWith("/api/verbs/")) return server.fetchImpl(url, init);
      sent.push(init!);
      return json(401, { ok: false, error: "session ended" });
    };
    const error = await callVerb("demo.do", {}, fetchImpl as typeof fetch).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 401, message: expect.stringContaining("isn't paired") });
    expect(sent.map((init) => (init.headers as Record<string, string>)["x-devhub-person"])).toEqual(
      ["session-1"],
    );
  });

  it("opens a new session before a refused socket tries again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const server = await paired();
      await isPaired(server.fetchImpl);
      const sockets: { protocols: unknown; onclose?: () => void; onopen?: () => void }[] = [];
      class Socket {
        protocols: unknown;
        onclose?: () => void;
        onopen?: () => void;
        constructor(_: string, protocols: unknown) {
          this.protocols = protocols;
          sockets.push(this);
        }
        close() {}
      }
      vi.stubGlobal("fetch", server.fetchImpl);
      const stop = connectEvents({
        onEvent: () => {},
        url: "ws://hub/api/events",
        WebSocket: Socket as unknown as typeof WebSocket,
      });
      // Refused (never opened): the server restarted and forgot session-1.
      sockets[0]!.onclose?.();
      await vi.advanceTimersByTimeAsync(500);
      await vi.waitFor(() => expect(sockets).toHaveLength(2));
      expect(sockets.map((s) => s.protocols)).toEqual([
        ["devhub", "session-1"],
        ["devhub", "session-2"],
      ]);
      stop();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("asks for a pairing link", async () => {
    const fetchImpl = vi.fn(async () => json(200, { ok: true }));
    await askForPairingLink(fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith("/api/pair/link", { method: "POST" });
  });

  it("offers the session's token as the event socket's second subprotocol", async () => {
    const server = await paired();
    await isPaired(server.fetchImpl);
    const opened: unknown[][] = [];
    class Socket {
      constructor(...args: unknown[]) {
        opened.push(args);
      }
      close() {}
    }
    const stop = connectEvents({
      onEvent: () => {},
      url: "ws://hub/api/events",
      WebSocket: Socket as unknown as typeof WebSocket,
    });
    stop();
    expect(opened).toEqual([["ws://hub/api/events", ["devhub", "session-1"]]]);
  });
});
