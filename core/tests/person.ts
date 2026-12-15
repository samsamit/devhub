// Test helpers for the person's credential (ADR 0006): a browser key as
// WebCrypto makes it, and a paired browser's session.

import { generateKeyPairSync, sign } from "node:crypto";
import { createPairing, SESSION_MESSAGE, type Pairing, type PublicJwk } from "../pairing.ts";

/** A browser's key pair (ECDSA P-256) and how it signs a challenge. */
export function browserKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as PublicJwk;
  const signs = (challenge: string) =>
    sign("sha256", Buffer.from(SESSION_MESSAGE + challenge), {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
  return { jwk, signs };
}

/** A pairing with one paired browser, its session token and every code it showed. */
export function pairedBrowser(): { pairing: Pairing; token: string; shown: string[] } {
  const shown: string[] = [];
  const pairing = createPairing({ show: (code) => shown.push(code) });
  const key = browserKey();
  pairing.showLink();
  const id = pairing.pair(shown[0], key.jwk)!;
  const challenge = pairing.challenge();
  const opened = pairing.session(id, challenge, key.signs(challenge));
  if (!opened.ok) throw new Error(`no session: ${opened.refused}`);
  return { pairing, token: opened.token, shown };
}
