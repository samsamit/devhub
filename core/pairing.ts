// The person's credential (ADR 0006, docs/specs/person-credential.md).
//
// Pairing: a one-time code, which only the server's own terminal ever shows
// (`show`), registers the browser's public key. The browser keeps the private
// key non-extractable; the server keeps only public keys, in memory and in
// `file`, so a browser stays paired across restarts and reading or copying the
// file gives nothing to sign with.
//
// A session: the browser signs a one-time challenge with its key and gets a
// random session token that lives only in this process's memory. Every call
// carries that token. A token taken from a browser (say by a process that
// held dev-hub's port while it restarted) is worth nothing to the next
// process, and a signature is worth one challenge of this one.

import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

export { PERSON_HEADER, PERSON_PROTOCOL, SESSION_MESSAGE } from "./person.ts";
import { SESSION_MESSAGE } from "./person.ts";

const CODE_TTL_MS = 10 * 60_000;
/** A second ask for the link within this shows nothing new. */
const SHOW_EVERY_MS = 5_000;
/** How often one code is shown before asking shows nothing until it expires. */
const SHOW_TIMES = 3;
const CHALLENGE_TTL_MS = 60_000;

/** A browser's public key: ECDSA P-256 as a JWK. */
export type PublicJwk = { kty: "EC"; crv: "P-256"; x: string; y: string };

export type PairingOptions = {
  /** Where paired browsers' public keys are kept; none keeps them in memory. */
  file?: string;
  /** Shows a pairing code to the person, in the server's own terminal only. Never a response. */
  show?: (code: string) => void;
  /** Told when a browser pairs, with its user agent, for the terminal. */
  onPaired?: (agent: string) => void;
  now?: () => number;
};

export type Pairing = {
  /**
   * Shows the live code through `show`, making one when none lives: at most
   * once per 5 seconds and 3 times per code, so asking can't flood the
   * terminal, and the same code while it lives, so asking can't spoil the
   * link the person is about to open.
   */
  showLink: () => void;
  /** Swaps a live code once for a paired key; its id, or null for anything else. */
  pair: (code: unknown, key: unknown, agent?: string) => string | null;
  /**
   * A one-time challenge for a paired browser to sign. The server keeps none:
   * a challenge carries its expiry and this process's MAC of it, so asking for
   * any number of them can't push out the one a browser is signing.
   */
  challenge: () => string;
  /**
   * A session token for a paired key's signature of a live challenge, used
   * once. Refused: "key" when no paired key signed it (this browser isn't
   * paired), "challenge" when the challenge isn't this process's, has
   * expired or was used (ask for a new one).
   */
  session: (keyId: unknown, challenge: unknown, signature: unknown) => SessionResult;
  /** Whether `token` is a session this process handed out. */
  knows: (token: string | undefined | null) => boolean;
  paired: () => number;
};

export type SessionResult =
  | { ok: true; token: string }
  | { ok: false; refused: "key" | "challenge" };

type Stored = { id: string; key: PublicJwk; pairedAt: string; agent: string };

const sha256 = (text: string) => createHash("sha256").update(text).digest();
const random = () => randomBytes(32).toString("base64url");
const B64URL = /^[\w-]+$/;

function publicJwk(value: unknown): PublicJwk | null {
  const k = value as Partial<PublicJwk> | null;
  if (!k || k.kty !== "EC" || k.crv !== "P-256") return null;
  if (typeof k.x !== "string" || typeof k.y !== "string") return null;
  if (!B64URL.test(k.x) || !B64URL.test(k.y) || k.x.length > 64 || k.y.length > 64) return null;
  const key = { kty: "EC", crv: "P-256", x: k.x, y: k.y } as const;
  try {
    createPublicKey({ key, format: "jwk" });
  } catch {
    return null;
  }
  return key;
}

function load(file: string | undefined): Stored[] {
  if (!file) return [];
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as { browsers?: unknown };
    if (!Array.isArray(data.browsers)) return [];
    return data.browsers.flatMap((b: Partial<Stored>) => {
      const key = publicJwk(b?.key);
      return key && typeof b.id === "string"
        ? [{ id: b.id, key, pairedAt: String(b.pairedAt ?? ""), agent: String(b.agent ?? "") }]
        : [];
    });
  } catch {
    return [];
  }
}

export function createPairing(options: PairingOptions = {}): Pairing {
  const { file, show = () => {}, onPaired = () => {}, now = Date.now } = options;
  const browsers = load(file);
  const sessions = new Set<string>();
  // Signs this process's challenges; a new process (a restart) knows none of the old ones.
  const macKey = randomBytes(32);
  const mac = (text: string) => createHmac("sha256", macKey).update(text).digest("base64url");
  /** Challenges signed for a session already, until they expire: only a paired key adds one. */
  const used = new Map<string, number>();
  let code: { hash: Buffer; value: string; expires: number; shown: number } | undefined;
  let shownAt = -Infinity;

  const save = () => {
    if (!file) return;
    // Whole or not at all: a crash mid-write must not unpair every browser.
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ browsers }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
  };

  return {
    showLink() {
      const at = now();
      if (!code || code.expires <= at) {
        const value = random();
        code = { value, hash: sha256(value), expires: at + CODE_TTL_MS, shown: 0 };
      } else if (at - shownAt < SHOW_EVERY_MS || code.shown >= SHOW_TIMES) {
        return;
      }
      code.shown += 1;
      shownAt = at;
      show(code.value);
    },
    pair(given, key, agent = "") {
      const live = code;
      if (!live || live.expires <= now() || typeof given !== "string") return null;
      if (!timingSafeEqual(sha256(given), live.hash)) return null;
      const jwk = publicJwk(key);
      if (!jwk) return null;
      code = undefined;
      const id = random();
      const name = agent.slice(0, 200);
      browsers.push({ id, key: jwk, pairedAt: new Date(now()).toISOString(), agent: name });
      save();
      onPaired(name);
      return id;
    },
    challenge() {
      const body = `${now() + CHALLENGE_TTL_MS}.${random()}`;
      return `${body}.${mac(body)}`;
    },
    session(keyId, challenge, signature) {
      const stale = { ok: false, refused: "challenge" } as const;
      const notPaired = { ok: false, refused: "key" } as const;
      if (typeof challenge !== "string" || challenge.length > 200) return stale;
      const [expires, nonce, tag, ...rest] = challenge.split(".");
      if (!expires || !nonce || !tag || rest.length > 0) return stale;
      const body = `${expires}.${nonce}`;
      const want = Buffer.from(mac(body));
      const given = Buffer.from(tag);
      if (given.length !== want.length || !timingSafeEqual(given, want)) return stale;
      const at = now();
      if (Number(expires) <= at) return stale;
      for (const [value, until] of used) if (until <= at) used.delete(value);
      if (used.has(challenge)) return stale;
      const browser = browsers.find((b) => b.id === keyId);
      if (!browser || typeof signature !== "string" || !B64URL.test(signature)) return notPaired;
      let valid = false;
      try {
        valid = verify(
          "sha256",
          Buffer.from(SESSION_MESSAGE + challenge),
          { key: createPublicKey({ key: browser.key, format: "jwk" }), dsaEncoding: "ieee-p1363" },
          Buffer.from(signature, "base64url"),
        );
      } catch {
        valid = false;
      }
      if (!valid) return notPaired;
      used.set(challenge, Number(expires));
      const token = random();
      sessions.add(token);
      return { ok: true, token };
    },
    knows: (token) => typeof token === "string" && sessions.has(token),
    paired: () => browsers.length,
  };
}
