import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, describeVerbs, PERSON_HEADER, SESSION_MESSAGE } from "@dev-hub/core/server";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import { createFakeQuery } from "@dev-hub/feature-sessions/fake-sdk";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createHub, installedNames, loadFeatures } from "./hub.ts";
import { terminalPairing } from "./pairing.ts";

/** A browser's key as WebCrypto makes it (ECDSA P-256), and how it signs a challenge. */
function browserKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const signs = (challenge: string) =>
    sign("sha256", Buffer.from(SESSION_MESSAGE + challenge), {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
  return { jwk: publicKey.export({ format: "jwk" }), signs };
}

describe("pairing links in the terminal", () => {
  it("prints a link to the instance's own address and a line when a browser pairs", () => {
    const written: string[] = [];
    const file = join(mkdtempSync(join(tmpdir(), "dev-hub-pairing-")), "paired-browsers.json");
    const pairing = terminalPairing({
      file,
      base: "http://localhost:5273",
      toStdout: false,
      write: (text) => (written.push(text), true),
    });
    pairing.showLink();
    const code = /#pair=([\w-]+)/.exec(written.join(""))?.[1];
    expect(written.join("")).toContain("http://localhost:5273/#pair=");
    pairing.pair(code, browserKey().jwk, "Mozilla/5.0 (Macintosh) Gecko/20100101 Firefox/140.0");
    expect(written.at(-1)).toMatch(/^dev-hub: Firefox paired at \d\d:\d\d\. Not you\?/);
    expect(written.at(-1)).not.toContain(code);
  });
});

describe("a session and the person's credential", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("never gets the token or the code in its environment, and calls as an agent", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-pairing-hub-")));
    mkdirSync(join(home, "work"));
    vi.stubEnv("DEV_HUB_HOME", home);
    const fake = createFakeQuery();
    const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
    const projects = await loadFeatures(["projects"]);
    const h = await createHub({ dbPath: ":memory:", installed: [...projects, sessions] });
    const written: string[] = [];
    const pairing = terminalPairing({
      file: join(home, "paired-browsers.json"),
      base: "http://localhost:5470",
      toStdout: true,
      write: (text) => (written.push(text), true),
    });
    const { app } = createApp({ ...h, pairing });
    type Answer = { ok: boolean; output: any; error?: string };
    const post = async (name: string, body: unknown, token?: string): Promise<Answer> => {
      const res = await app.request(`/api/verbs/${name}`, {
        method: "POST",
        body: JSON.stringify(body),
        headers: {
          "content-type": "application/json",
          ...(token ? { [PERSON_HEADER]: token } : {}),
        },
      });
      return (await res.json()) as Answer;
    };

    await app.request("/api/pair/link", { method: "POST" });
    const code = /#pair=([\w-]+)/.exec(written.join(""))![1]!;
    const key = browserKey();
    const ask = async (path: string, body: unknown) =>
      (await (
        await app.request(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json()) as Record<string, string>;
    const { keyId } = await ask("/api/pair", { code, key: key.jwk });
    const { challenge } = await ask("/api/pair/challenge", {});
    const signature = key.signs(challenge!);
    const { token } = (await ask("/api/pair/session", { keyId, challenge, signature })) as {
      token: string;
    };
    const { output } = await post("projects.add", { path: join(home, "work") }, token);
    const started = await post(
      "sessions.start",
      { projectId: output.project.id, prompt: "Hi" },
      token,
    );
    expect(started.ok).toBe(true);
    await vi.waitFor(() => expect(fake.runs).toHaveLength(1));
    const env = JSON.stringify(fake.runs[0]!.options.env ?? process.env);
    expect(env).not.toContain(token);
    expect(env).not.toContain(signature);
    expect(env).not.toContain(code);
    // The session's own HTTP calls carry no token: an agent's, refused a person-only verb.
    const id = started.output.session?.id ?? started.output.id;
    const mode = await post("sessions.setPermissionMode", { id, mode: "bypassPermissions" });
    expect(mode).toMatchObject({ ok: false, error: expect.stringContaining("user's") });
    expect(fake.runs[0]!.options.env).toBeDefined();
    await h.stop();
  });
});

describe("every person-only verb of every installed feature", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is refused to an unpaired HTTP call, whatever its input", async () => {
    vi.stubEnv("DEV_HUB_HOME", realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-pairing-all-"))));
    const all = await loadFeatures(installedNames());
    // Every installed feature on, so each one's verbs are registered.
    const home = process.env.DEV_HUB_HOME!;
    writeFileSync(join(home, "features.json"), JSON.stringify({ on: installedNames(), off: [] }));
    const h = await createHub({ dbPath: ":memory:", installed: all });
    const { app } = createApp(h);
    const personOnly = describeVerbs(h.registry).filter((v) => !v.agents);
    // Workspaces' settings and remove (T-21) among them, while it is installed.
    if (installedNames().includes("workspaces")) {
      expect(personOnly.map((v) => v.name)).toEqual(
        expect.arrayContaining(["workspaces.setSetting", "workspaces.remove"]),
      );
    }
    expect(personOnly.length).toBeGreaterThan(10);
    for (const verb of personOnly) {
      const res = await app.request(`/api/verbs/${verb.name}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-devhub-caller": "user" },
        body: "{}",
      });
      expect([verb.name, res.status]).toEqual([verb.name, 403]);
    }
    await h.stop();
  });
});
