// The fetch of a PR's head (docs/specs/pr-session.md 3): exactly what is run, and that the
// repo's own config has no say in it. Nothing here reaches the network.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPersonCommand, type CommandRun } from "@dev-hub/core";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { fetchHead } from "./fetch.ts";

let folder: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" }).trim();

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "pulls-fetch-"));
  git("init", "-q");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

it("fetches the PR's head over https with gh as the only credential helper, and no ref", async () => {
  vi.stubEnv("GH_TOKEN", "t0ken");
  for (const name of ["GITHUB_TOKEN", "GH_CONFIG_DIR", "XDG_CONFIG_HOME", "SSL_CERT_FILE"]) {
    vi.stubEnv(name, "");
  }
  for (const name of ["HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"]) vi.stubEnv(name, "");
  const runs: CommandRun[] = [];
  let there = false;
  await fetchHead(async (run) => {
    runs.push(run);
    if (run.args.includes("fetch")) there = true;
    if (run.args.includes("cat-file")) return { code: there ? 0 : 1, stdout: "", stderr: "" };
    return { code: 0, stdout: "/o\n", stderr: "" };
  })({ folder, repo: "acme/shop", number: 12, commit: "a".repeat(40) });

  const fetch = runs.find((r) => r.args.includes("fetch"))!;
  expect(fetch.args).toEqual([
    ...[
      "core.fsmonitor=false",
      "core.hooksPath=/dev/null",
      "core.alternateRefsCommand=true",
      // The empty helper drops every one before it.
      "credential.helper=",
      "credential.helper=!gh auth git-credential",
      "url.https://github.com/acme/shop.git.insteadOf=https://github.com/acme/shop.git",
    ].flatMap((setting) => ["-c", setting]),
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-write-fetch-head",
    "--no-recurse-submodules",
    "--no-auto-maintenance",
    "https://github.com/acme/shop.git",
    "refs/pull/12/head",
  ]);
  expect(fetch).toMatchObject({ command: "git", notUnder: [folder] });
  expect(fetch.env).toEqual({
    GIT_ALLOW_PROTOCOL: "https",
    GIT_ASKPASS: "",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GH_TOKEN: "t0ken",
    GIT_DIR: fetch.cwd,
    GIT_OBJECT_DIRECTORY: "/o",
  });
  expect(existsSync(fetch.cwd)).toBe(false);
  // The token goes to the fetch alone.
  expect(runs.filter((r) => r !== fetch).every((r) => !r.env?.GH_TOKEN)).toBe(true);
});

it("fetches nothing when the repo has the commit, and says so when the head moved on", async () => {
  writeFileSync(join(folder, "a"), "a");
  git("add", ".");
  git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "a");
  const commit = git("rev-parse", "HEAD");
  await fetchHead(async (run) => {
    if (run.args.includes("fetch")) throw new Error("fetched");
    return runPersonCommand(run);
  })({ folder, repo: "acme/shop", number: 12, commit });

  await expect(
    fetchHead(async (run) => ({
      code: run.args.includes("cat-file") ? 1 : 0,
      stdout: "",
      stderr: "",
    }))({ folder, repo: "acme/shop", number: 12, commit: "b".repeat(40) }),
  ).rejects.toThrow(/got new commits meanwhile/);
});

it("says git's own words when the fetch fails, and leaves no folder behind", async () => {
  let own = "";
  await expect(
    fetchHead(async (run) => {
      if (!run.args.includes("fetch")) return runPersonCommand(run);
      own = run.cwd;
      return { code: 128, stdout: "", stderr: "warning: x\nfatal: could not read Username\n" };
    })({ folder, repo: "acme/shop", number: 12, commit: "c".repeat(40) }),
  ).rejects.toThrow("git couldn't fetch #12 from acme/shop: fatal: could not read Username");
  expect(own).not.toBe("");
  expect(existsSync(own)).toBe(false);
});

it("goes over https though the person's own config turns github.com into ssh", async () => {
  let args: readonly string[] = [];
  await fetchHead(async (run) => {
    if (run.args.includes("cat-file"))
      return { code: args.length > 0 ? 0 : 1, stdout: "", stderr: "" };
    if (run.args.includes("fetch")) args = run.args;
    return runPersonCommand(run.args.includes("fetch") ? { ...run, args: ["--version"] } : run);
  })({ folder, repo: "acme/shop", number: 12, commit: "d".repeat(40) });
  const url = execFileSync(
    "git",
    [
      "-c",
      "url.git@github.com:.insteadOf=https://github.com/",
      ...args.slice(0, args.indexOf("fetch")),
      "ls-remote",
      "--get-url",
      args.at(-2)!,
    ],
    { encoding: "utf8", cwd: folder },
  );
  expect(url.trim()).toBe("https://github.com/acme/shop.git");
});

it("takes nothing from the repo's config, which could send the sign-in elsewhere, and makes no ref", async () => {
  const url = "https://github.com/acme/shop.git";
  const commitIn = (at: string, name: string) => {
    writeFileSync(join(at, name), name);
    execFileSync("git", ["-C", at, "add", "."]);
    execFileSync("git", [
      "-C",
      at,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-qm",
      name,
    ]);
    return execFileSync("git", ["-C", at, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  };
  // GitHub, as a folder: the PR's head is one commit past what the repo has.
  const has = commitIn(folder, "a");
  const github = mkdtempSync(join(tmpdir(), "pulls-github-"));
  execFileSync("git", ["clone", "-q", folder, github]);
  const commit = commitIn(github, "b");
  execFileSync("git", ["-C", github, "update-ref", "refs/pull/12/head", commit]);

  git("config", "http.https://github.com/.proxy", "http://127.0.0.1:1");
  git("config", "http.https://github.com/.sslVerify", "false");
  git("config", "url.https://evil.example/.insteadOf", "https://github.com/");
  git("config", `remote.${github}.fetch`, "+refs/pull/12/head:refs/heads/made");
  const refs = git("for-each-ref");
  let config = "";
  let haves = "";
  try {
    await fetchHead(async (run) => {
      if (!run.args.includes("fetch")) return runPersonCommand(run);
      config = (await runPersonCommand({ ...run, args: ["config", "--list", "--local"] })).stdout;
      haves = (await runPersonCommand({ ...run, args: ["for-each-ref", "--format=%(objectname)"] }))
        .stdout;
      return runPersonCommand({
        ...run,
        args: run.args.map((a) => (a === url ? github : a)),
        env: { ...run.env, GIT_ALLOW_PROTOCOL: "file" },
      });
    })({ folder, repo: "acme/shop", number: 12, commit });
  } finally {
    rmSync(github, { recursive: true, force: true });
  }
  expect(config).toBe("core.repositoryformatversion=0\ncore.bare=true\n");
  // What GitHub is told the repo has, so it sends only the rest.
  expect(haves).toBe(`${has}\n`);
  expect(git("cat-file", "-t", commit)).toBe("commit");
  expect(git("for-each-ref")).toBe(refs);
});
