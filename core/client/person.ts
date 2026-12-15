// The browser's half of the person's credential (ADR 0006). Pairing makes an
// ECDSA key pair whose private key can't leave the browser (non-extractable,
// kept in this origin's IndexedDB) and registers its public key with the
// pairing link's code. Each tab then opens a session: it signs a one-time
// challenge and gets a token that lives only in the server process's memory.
// Every verb call and event socket carries that token, never the key, so
// whatever answers on dev-hub's port while it restarts gets nothing it can
// use later.

import { PERSON_HEADER, PERSON_PROTOCOL, SESSION_MESSAGE } from "../person.ts";

const LINK = /^#pair=([\w-]+)$/;
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;

/** What this browser keeps: the key pair and the id the server knows its public key by. */
export type SavedKey = { keyId: string; keys: CryptoKeyPair };

export type KeyStore = {
  get: () => Promise<SavedKey | undefined>;
  set: (saved: SavedKey) => Promise<void>;
};

/** The key in IndexedDB: a CryptoKey is stored as itself, its private half still unreadable. */
function indexedDbStore(): KeyStore {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("dev-hub.person", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("keys");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const run = async <T>(mode: IDBTransactionMode, act: (s: IDBObjectStore) => IDBRequest<T>) => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const request = act(db.transaction("keys", mode).objectStore("keys"));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    get: () => run<SavedKey | undefined>("readonly", (s) => s.get("browser")),
    set: async (saved) => void (await run("readwrite", (s) => s.put(saved, "browser"))),
  };
}

let store: KeyStore | undefined;
const keyStore = () => (store ??= indexedDbStore());
/** For tests: where the key is kept. */
export function useKeyStore(next: KeyStore) {
  store = next;
  session = undefined;
  current = null;
  hadSession = false;
}

/** Tells other tabs this browser paired, so their pairing screens go on. */
export const PAIRED_CHANNEL = "dev-hub.person";

const post = (fetchImpl: typeof fetch, path: string, body: unknown) =>
  fetchImpl(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const answer = async (res: Response) =>
  (await res.json().catch(() => ({}))) as Record<string, unknown>;

/**
 * Pairs this browser when the address is a pairing link (`/#pair=<code>`):
 * registers a new key with the code, once. The code leaves the address
 * either way. "spent" when the server refused it (used or expired).
 */
export async function pairFromLink(fetchImpl: typeof fetch = fetch) {
  if (!location.hash.startsWith("#pair=")) return undefined;
  const code = LINK.exec(location.hash)?.[1];
  history.replaceState(null, "", location.pathname + location.search);
  if (!code) return "spent" as const;
  const keys = await crypto.subtle.generateKey(ALGORITHM, false, ["sign", "verify"]);
  // Kept before the code is spent: a browser that can't keep a key mustn't use up the link.
  // A key this browser paired before comes back when the link fails.
  const before = await keyStore()
    .get()
    .catch(() => undefined);
  await keyStore().set({ keyId: "", keys });
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const key = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
  const res = await post(fetchImpl, "/api/pair", { code, key });
  const body = await answer(res);
  if (!res.ok || typeof body.keyId !== "string") {
    if (before) await keyStore().set(before);
    return "spent" as const;
  }
  await keyStore().set({ keyId: body.keyId, keys });
  session = undefined;
  try {
    new BroadcastChannel(PAIRED_CHANNEL).postMessage("paired");
  } catch {
    // No other tabs to tell.
  }
  return "paired" as const;
}

const base64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** Opens a session with the kept key; null when this browser has no key the server knows. */
async function openSession(fetchImpl: typeof fetch, retry = true): Promise<string | null> {
  // No IndexedDB (a private window may have none) holds no key: not paired.
  const saved = await keyStore()
    .get()
    .catch(() => undefined);
  if (!saved?.keyId) return null;
  const asked = await post(fetchImpl, "/api/pair/challenge", {});
  const { challenge } = await answer(asked);
  if (!asked.ok || typeof challenge !== "string")
    throw new Error(`dev-hub answered ${asked.status}`);
  const signed = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    saved.keys.privateKey,
    new TextEncoder().encode(SESSION_MESSAGE + challenge),
  );
  const res = await post(fetchImpl, "/api/pair/session", {
    keyId: saved.keyId,
    challenge,
    signature: base64url(signed),
  });
  const body = await answer(res);
  // 409: the challenge went stale (a restart between asking and signing): sign a new one, once.
  if (res.status === 409 && retry) return openSession(fetchImpl, false);
  if (res.status === 403) return null;
  if (!res.ok || typeof body.token !== "string") throw new Error(`dev-hub answered ${res.status}`);
  return body.token;
}

let session: Promise<string | null> | undefined;
/** The token of the last session opened, for what can't wait (a socket opening). */
let current: string | null = null;
/** Whether this tab has had a session: from then on a call never goes out without one. */
let hadSession = false;
const unpairedListeners = new Set<() => void>();

/**
 * This tab's session token, opening one when there is none (or `fresh`, after
 * the server forgot it): null when this browser isn't paired.
 */
export function personSession(
  options: { fresh?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<string | null> {
  if (options.fresh || !session) {
    const opening = openSession(options.fetchImpl ?? fetch);
    session = opening;
    opening.then(
      (token) => {
        if (session === opening) current = token;
        if (token !== null) hadSession = true;
        if (token === null) for (const listener of unpairedListeners) listener();
      },
      () => {
        if (session === opening) session = undefined;
      },
    );
  }
  return session;
}

/** Whether this tab has had a session; a call without one would then run as an agent's. */
export const wasPaired = () => hadSession;

/** The last session's token, without asking; null before one opened. */
export const currentSession = () => current;

/** Called when this browser turns out not to be paired (any more): show the pairing screen. */
export function onUnpaired(listener: () => void): () => void {
  unpairedListeners.add(listener);
  return () => unpairedListeners.delete(listener);
}

/** The header a verb call carries for `token`. */
export const personHeaders = (token: string | null): Record<string, string> =>
  token ? { [PERSON_HEADER]: token } : {};

/** The event socket's subprotocols for `token`: `devhub` and the token. */
export const personProtocols = (token: string | null): string[] | undefined =>
  token ? [PERSON_PROTOCOL, token] : undefined;

/** Whether this browser is paired: it can open a session. */
export async function isPaired(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  return (await personSession({ fetchImpl })) !== null;
}

/** Asks the server to print a pairing link in its own terminal. */
export async function askForPairingLink(fetchImpl: typeof fetch = fetch): Promise<void> {
  const res = await fetchImpl("/api/pair/link", { method: "POST" });
  if (!res.ok) throw new Error(`dev-hub answered ${res.status}`);
}
