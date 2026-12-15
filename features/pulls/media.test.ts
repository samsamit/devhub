// Media in a PR's text (pr-media.md): which URLs are media and how each is read, the type
// read from the bytes, and pulls.media at the verb seam on the fake GitHub. Nothing here
// reaches the real GitHub.

import { migrate, openDatabase, type Clock, type VerbContext } from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { fakeGitHub, type FakeGitHub } from "./fake-gh.ts";
import type { Runner } from "./gh.ts";
import { createPullsFeature } from "./manifest.ts";
import { signedUrls, sniff } from "./media.ts";
import { mediaSource } from "./media-source.ts";

const REPO = "acme/shop";
const ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const ID2 = "0b0e2c1a-1111-4222-8333-944445555666";

/** The first bytes of each kind, padded: enough for the sniff. */
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0]);
const GIF = bytes([...Buffer.from("GIF89a")]);
const WEBP = bytes([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP")]);
const MP4 = bytes([0, 0, 0, 0x20, ...Buffer.from("ftypisom")]);
const WEBM = bytes([0x1a, 0x45, 0xdf, 0xa3]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

function bytes(head: number[], size = 64): Uint8Array {
  const out = new Uint8Array(Math.max(size, head.length));
  out.set(head);
  return out;
}

describe("which URLs are media (pr-media.md 2)", () => {
  const cases: [string, string, ReturnType<typeof mediaSource>][] = [
    ["an upload", `https://github.com/user-attachments/assets/${ID}`, { kind: "upload", id: ID }],
    [
      "a repo's upload",
      `https://github.com/acme/shop/assets/123/${ID.toUpperCase()}`,
      { kind: "upload", id: ID },
    ],
    [
      "a signed upload, by its id",
      `https://private-user-images.githubusercontent.com/7/717-${ID}.png?jwt=old`,
      { kind: "upload", id: ID },
    ],
    [
      "a file of the PR's repo",
      "https://github.com/acme/shop/raw/pr-media/eng-1/a%20b.gif",
      { kind: "file", repo: REPO, segments: ["pr-media", "eng-1", "a b.gif"] },
    ],
    [
      "a blob with raw=true",
      "https://github.com/Acme/Shop/blob/main/docs/x.png?raw=true",
      { kind: "file", repo: "Acme/Shop", segments: ["main", "docs", "x.png"] },
    ],
    [
      "raw.githubusercontent of the PR's repo",
      "https://raw.githubusercontent.com/acme/shop/main/x.png",
      { kind: "file", repo: REPO, segments: ["main", "x.png"] },
    ],
    [
      "another repo's file, anonymously",
      "https://github.com/other/lib/raw/main/x.png",
      { kind: "anonymous", url: "https://raw.githubusercontent.com/other/lib/main/x.png" },
    ],
    [
      "an old public upload",
      "https://user-images.githubusercontent.com/12/abc-1.png",
      { kind: "anonymous", url: "https://user-images.githubusercontent.com/12/abc-1.png" },
    ],
    ["another host", "https://example.com/x.png", null],
    ["camo", "https://camo.githubusercontent.com/abc/def", null],
    ["http", `http://github.com/user-attachments/assets/${ID}`, null],
    ["a port", `https://github.com:8443/user-attachments/assets/${ID}`, null],
    ["a blob page", "https://github.com/acme/shop/blob/main/x.png", null],
    ["a climb", "https://github.com/acme/shop/raw/main/%2E%2E/x.png", null],
    ["an encoded slash", "https://github.com/acme/shop/raw/main/a%2Fb.png", null],
    ["a climb encoded twice", "https://github.com/acme/shop/raw/main/%252e%252e/x.png", null],
    ["no path after the ref", "https://github.com/acme/shop/raw/main", null],
    ["a data URL", "data:image/png;base64,AAAA", null],
  ];
  it.each(cases)("%s", (_, url, want) => {
    expect(mediaSource(url, REPO)).toEqual(want);
  });
});

describe("the type is read from the bytes (pr-media.md 4)", () => {
  it.each([
    ["image/png", PNG],
    ["image/jpeg", JPEG],
    ["image/gif", GIF],
    ["image/webp", WEBP],
    ["video/mp4", MP4],
    ["video/webm", WEBM],
    [null, SVG],
    [null, Buffer.from("<html><body>hi</body></html>")],
    [null, new Uint8Array(3)],
  ])("%s", (want, data) => {
    expect(sniff(data)).toBe(want);
  });
});

it("takes an upload's signed link only from an attribute, never from text", () => {
  const signed = (n: number) =>
    `https://private-user-images.githubusercontent.com/1/${n}-${ID}.png?jwt=J&amp;x=1`;
  const html = `<code>${signed(1)}</code><img src="${signed(2)}">`;
  expect(signedUrls(html).get(ID)).toBe(signed(2).replace("&amp;", "&"));
});

describe("pulls.media (pr-media.md 3)", () => {
  let github: FakeGitHub;
  let feature: ReturnType<typeof createPullsFeature>;
  let ctx: VerbContext;
  let number: number;
  let t: number;
  /** Time moves only when a test moves it; the poll's timers never fire. */
  const clock: Clock = { now: () => t, setTimer: () => 0, clearTimer: () => {} };

  const git: Runner = async (args) =>
    args[2] === "remote"
      ? { code: 0, stdout: `origin\tgit@github.com:${REPO}.git (fetch)\n`, stderr: "" }
      : { code: 1, stdout: "", stderr: "" };

  beforeEach(async () => {
    t = Date.parse("2026-12-14T09:00:00Z");
    github = fakeGitHub({ now: () => t });
    github.repo(REPO);
    number = github.open(REPO, { head: "eng-1", title: "Media" });
    feature = createPullsFeature({ gh: github.gh, git, clock, fetch: github.fetch });
    const db = openDatabase(":memory:");
    migrate(db, [feature]);
    ctx = {
      db,
      emit: () => {},
      call: async (name) => {
        if (name === "projects.list") return { projects: [{ id: "p1", path: "/w/shop" }] };
        if (name === "sessions.list") return { sessions: [] };
        throw new Error(`unexpected verb ${name}`);
      },
    };
    await feature.start!(ctx);
  });

  type Media = { type: string; size: number; data: string };
  const media = async (url: string) => {
    const v = feature.verbs.find((x) => x.name === "pulls.media")!;
    return v.output.parse(
      await v.run(v.input.parse({ projectId: "p1", number, url }), ctx),
    ) as Media;
  };
  const uploadQueries = () => github.queries.filter((q) => q.query.includes("bodyHTML"));

  it("reads uploads by their signed URL from one bodyHTML query, sending no credential", async () => {
    const ID3 = "9c9c9c9c-1111-4222-8333-944445555666";
    github.upload(ID, PNG);
    github.upload(ID2, MP4, "mp4");
    github.upload(ID3, GIF, "gif");
    github.reviewWithThreads(REPO, number, {
      author: "bob",
      state: "COMMENTED",
      at: Date.now(),
      threads: [
        {
          path: "a.ts",
          diffHunk: "@@ -1 +1 @@\n+a",
          comments: [
            { body: `![](https://github.com/user-attachments/assets/${ID3})`, at: Date.now() },
          ],
        },
      ],
    });
    github.detail(REPO, number, {
      body: `![shot](https://github.com/user-attachments/assets/${ID})`,
    });
    github.comment(REPO, number, {
      author: "bob",
      body: `https://github.com/user-attachments/assets/${ID2}`,
      at: Date.now(),
    });
    const one = await media(`https://github.com/user-attachments/assets/${ID}`);
    expect(one).toEqual({
      type: "image/png",
      size: PNG.length,
      data: Buffer.from(PNG).toString("base64"),
    });
    expect((await media(`https://github.com/user-attachments/assets/${ID2}`)).type).toBe(
      "video/mp4",
    );
    expect(uploadQueries()).toHaveLength(1);
    expect(github.fetches.map((f) => new URL(f.url).hostname)).toEqual([
      "private-user-images.githubusercontent.com",
      "private-user-images.githubusercontent.com",
    ]);
    for (const f of github.fetches) {
      expect(f.init.credentials).toBe("omit");
      expect(f.init.redirect).toBe("manual");
      expect(new Headers(f.init.headers).has("authorization")).toBe(false);
    }
  });

  it("reads the uploads again for one a newer comment added, at most every 30 s", async () => {
    github.upload(ID, PNG);
    github.upload(ID2, MP4, "mp4");
    github.detail(REPO, number, { body: `https://github.com/user-attachments/assets/${ID}` });
    await media(`https://github.com/user-attachments/assets/${ID}`);
    github.comment(REPO, number, {
      author: "bob",
      body: `https://github.com/user-attachments/assets/${ID2}`,
      at: Date.now(),
    });
    const two = `https://github.com/user-attachments/assets/${ID2}`;
    // Within 30 s of the last read, a missing one isn't worth another query.
    await expect(media(two)).rejects.toThrow(/isn't in this pull request/);
    expect(uploadQueries()).toHaveLength(1);
    t += 30_000;
    expect((await media(two)).type).toBe("video/mp4");
    await expect(
      media("https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000000"),
    ).rejects.toThrow(/isn't in this pull request/);
    expect(uploadQueries()).toHaveLength(2);
  });

  it("refuses an upload that isn't in this PR's text", async () => {
    github.upload(ID, PNG);
    await expect(media(`https://github.com/user-attachments/assets/${ID}`)).rejects.toThrow(
      /isn't in this pull request/,
    );
    expect(github.fetches).toHaveLength(0);
  });

  it("reads a file of the PR's repo through the contents GET, a ref with a slash too", async () => {
    github.file(REPO, "pr-media", "eng-1/walk.gif", GIF);
    github.file(REPO, "feature/x", "shot(1).png", PNG);
    expect((await media("https://github.com/acme/shop/raw/pr-media/eng-1/walk.gif")).type).toBe(
      "image/gif",
    );
    expect((await media("https://github.com/acme/shop/raw/feature/x/shot(1).png")).type).toBe(
      "image/png",
    );
    await expect(media("https://github.com/acme/shop/raw/a/b/c/gone.png")).rejects.toThrow(
      /no such file/,
    );
    const rest = github.calls.filter((c) => c[1] === "-i" && c[3] === "GET").map((c) => c[4]);
    expect(rest).toEqual([
      "repos/acme/shop/contents/eng-1/walk.gif?ref=pr-media",
      "repos/acme/shop/contents/x/shot%281%29.png?ref=feature",
      "repos/acme/shop/contents/shot%281%29.png?ref=feature%2Fx",
      "repos/acme/shop/contents/b/c/gone.png?ref=a",
      "repos/acme/shop/contents/c/gone.png?ref=a%2Fb",
      "repos/acme/shop/contents/gone.png?ref=a%2Fb%2Fc",
    ]);
  });

  it("refuses a file past the cap before reading it, and a type it doesn't show", async () => {
    github.file(REPO, "main", "big.mp4", MP4, { size: 30 * 1024 * 1024 });
    github.file(REPO, "main", "x.svg", SVG);
    await expect(media("https://github.com/acme/shop/raw/main/big.mp4")).rejects.toThrow(
      /too large to show here/,
    );
    await expect(media("https://github.com/acme/shop/raw/main/x.svg")).rejects.toThrow(
      /not an image or video/,
    );
    expect(github.fetches.some((f) => f.url.includes("big.mp4"))).toBe(false);
  });

  it("stops a read that passes the cap, whatever the server said", async () => {
    const url = "https://user-images.githubusercontent.com/1/huge.png";
    github.serve(url, bytes([...PNG], 11 * 1024 * 1024), { lie: true });
    await expect(media(url)).rejects.toThrow(/too large to show here \(over 10 MB\)/);
  });

  it("follows a redirect only to a GitHub media host", async () => {
    const ok = "https://user-images.githubusercontent.com/1/a.png";
    const bad = "https://user-images.githubusercontent.com/1/b.png";
    github.redirect(ok, "https://objects.githubusercontent.com/a.png");
    github.serve("https://objects.githubusercontent.com/a.png", JPEG);
    github.redirect(bad, "https://evil.example/b.png");
    expect((await media(ok)).type).toBe("image/jpeg");
    await expect(media(bad)).rejects.toThrow(/redirected off GitHub/);
    const hops = [1, 2, 3, 4, 5].map(
      (n) => `https://user-images.githubusercontent.com/1/hop${n}.png`,
    );
    hops.slice(0, 4).forEach((from, i) => github.redirect(from, hops[i + 1]!));
    github.serve(hops[4]!, PNG);
    await expect(media(hops[0]!)).rejects.toThrow(/redirected it too many times/);
    expect(github.fetches.map((f) => f.url)).not.toContain("https://evil.example/b.png");
  });

  it("refuses a URL that isn't media, and asks GitHub nothing under the budget floor", async () => {
    await expect(media("https://example.com/x.png")).rejects.toThrow(/isn't a GitHub image/);
    github.detail(REPO, number, { body: `https://github.com/user-attachments/assets/${ID}` });
    github.upload(ID, PNG);
    github.remaining = 10;
    await feature.verbs.find((x) => x.name === "pulls.refresh")!.run({ projectId: "p1" }, ctx);
    const before = github.calls.length;
    await expect(media(`https://github.com/user-attachments/assets/${ID}`)).rejects.toThrow(
      /budget is low/,
    );
    expect(github.calls.length).toBe(before);
  });

  it("says why a read failed in pulls' words, never naming a signed link", async () => {
    github.upload(ID, PNG);
    github.detail(REPO, number, { body: `https://github.com/user-attachments/assets/${ID}` });
    let down = true;
    const flaky = createPullsFeature({
      gh: github.gh,
      git,
      clock,
      fetch: (url, init) =>
        down ? Promise.reject(new Error(`connect ECONNREFUSED ${url}`)) : github.fetch(url, init),
    });
    await flaky.start!(ctx);
    const v = flaky.verbs.find((x) => x.name === "pulls.media")!;
    const read = (url: string) => v.run({ projectId: "p1", number, url }, ctx);
    const failed = (await read(`https://github.com/user-attachments/assets/${ID}`).catch(
      (e: unknown) => e,
    )) as Error;
    expect(failed.message).toMatch(/couldn't be reached/);
    expect(failed.message).not.toMatch(/jwt|private-user-images/);
    down = false;
    await expect(read("https://user-images.githubusercontent.com/1/gone.png")).rejects.toThrow(
      /GitHub doesn't give it/,
    );
    github.networkDown();
    await expect(read("https://github.com/acme/shop/raw/main/a.png")).rejects.toThrow(
      /GitHub couldn't be read/,
    );
  });

  it("keeps what it read: asking again reads nothing", async () => {
    github.file(REPO, "main", "a.png", PNG);
    await media("https://github.com/acme/shop/raw/main/a.png");
    const [calls, fetches] = [github.calls.length, github.fetches.length];
    await media("https://raw.githubusercontent.com/acme/shop/main/a.png");
    await media("https://github.com/acme/shop/raw/main/a.png");
    expect([github.calls.length, github.fetches.length]).toEqual([calls, fetches]);
  });
});
