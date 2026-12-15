import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createPairing } from "../pairing.ts";
import { browserKey } from "./person.ts";

function pairing(options: { file?: string } = {}) {
  const shown: string[] = [];
  const paired: string[] = [];
  let clock = 1_000_000;
  const p = createPairing({
    ...options,
    show: (code) => shown.push(code),
    onPaired: (agent) => paired.push(agent),
    now: () => clock,
  });
  return { p, shown, paired, tick: (ms: number) => (clock += ms) };
}

describe("pairing", () => {
  it("swaps the shown code once for a paired key", () => {
    const { p, shown, paired } = pairing();
    const key = browserKey();
    p.showLink();
    expect(shown).toHaveLength(1);
    const id = p.pair(shown[0], key.jwk, "Chrome");
    expect(id).toMatch(/^[\w-]{43}$/);
    expect(p.pair(shown[0], browserKey().jwk)).toBeNull();
    expect(paired).toEqual(["Chrome"]);
    expect(p.paired()).toBe(1);
  });

  it("refuses a wrong code, no code, a code past its 10 minutes and a key that isn't one", () => {
    const { p, shown, tick } = pairing();
    const { jwk } = browserKey();
    expect(p.pair("anything", jwk)).toBeNull();
    p.showLink();
    expect(p.pair(`${shown[0]}x`, jwk)).toBeNull();
    expect(p.pair(shown[0], { kty: "EC", crv: "P-256", x: "AAAA", y: "AAAA" })).toBeNull();
    expect(p.pair(shown[0], { kty: "RSA" })).toBeNull();
    tick(10 * 60_000);
    expect(p.pair(shown[0], jwk)).toBeNull();
  });

  it("shows one code while it lives, every 5 seconds at most and 3 times in all", () => {
    const { p, shown, tick } = pairing();
    for (let i = 0; i < 10; i++) {
      p.showLink();
      tick(5_000);
    }
    expect(shown).toEqual([shown[0], shown[0], shown[0]]);
    tick(10 * 60_000);
    p.showLink();
    expect(shown[3]).not.toBe(shown[0]);
  });

  it("opens a session for a paired key's signature of a live challenge, once", () => {
    const { p, shown } = pairing();
    const key = browserKey();
    p.showLink();
    const id = p.pair(shown[0], key.jwk)!;
    const challenge = p.challenge();
    const opened = p.session(id, challenge, key.signs(challenge));
    expect(opened.ok && p.knows(opened.token)).toBe(true);
    expect(p.session(id, challenge, key.signs(challenge))).toEqual({
      ok: false,
      refused: "challenge",
    });
  });

  it("tells a key it doesn't know from a challenge that's stale, forged or another process's", () => {
    const { p, shown, tick } = pairing();
    const key = browserKey();
    p.showLink();
    const id = p.pair(shown[0], key.jwk)!;
    const notPaired = { ok: false, refused: "key" };
    const stale = { ok: false, refused: "challenge" };
    let challenge = p.challenge();
    expect(p.session(id, challenge, browserKey().signs(challenge))).toEqual(notPaired);
    expect(p.session(id, challenge, "AAAA")).toEqual(notPaired);
    expect(p.session("nobody", challenge, key.signs(challenge))).toEqual(notPaired);
    expect(p.session(id, "made-up", key.signs("made-up"))).toEqual(stale);
    const [expires, nonce] = challenge.split(".");
    const forged = `${Number(expires) + 1e9}.${nonce}.${challenge.split(".")[2]}`;
    expect(p.session(id, forged, key.signs(forged))).toEqual(stale);
    const other = pairing().p.challenge();
    expect(p.session(id, other, key.signs(other))).toEqual(stale);
    challenge = p.challenge();
    tick(60_000);
    expect(p.session(id, challenge, key.signs(challenge))).toEqual(stale);
  });

  it("can't be flooded: any number of challenges asked leaves a browser's own one good", () => {
    const { p, shown } = pairing();
    const key = browserKey();
    p.showLink();
    const id = p.pair(shown[0], key.jwk)!;
    const mine = p.challenge();
    for (let i = 0; i < 10_000; i++) p.challenge();
    expect(p.session(id, mine, key.signs(mine)).ok).toBe(true);
  });

  it("knows no session token it didn't hand out", () => {
    const { p } = pairing();
    expect(p.knows(undefined)).toBe(false);
    expect(p.knows("")).toBe(false);
    expect(p.knows("x".repeat(43))).toBe(false);
  });

  it("keeps public keys only, in a 0600 file: a restart knows the browser, not its sessions", () => {
    const file = join(mkdtempSync(join(tmpdir(), "dev-hub-pair-")), "paired-browsers.json");
    const first = pairing({ file });
    const key = browserKey();
    first.p.showLink();
    const id = first.p.pair(first.shown[0], key.jwk, "Firefox")!;
    let challenge = first.p.challenge();
    const opened = first.p.session(id, challenge, key.signs(challenge));
    const token = opened.ok ? opened.token : "";
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain(first.shown[0]);
    expect(text).not.toContain(token);
    expect(text).not.toContain('"d"');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const again = pairing({ file });
    expect(again.p.paired()).toBe(1);
    expect(again.p.knows(token)).toBe(false);
    challenge = again.p.challenge();
    expect(again.p.session(id, challenge, key.signs(challenge)).ok).toBe(true);
  });
});
