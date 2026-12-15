// Spike (LOCAL-56): several Claude accounts. What do a config directory
// (CLAUDE_CONFIG_DIR) and a token (CLAUDE_CODE_OAUTH_TOKEN) mean for which
// account `claude` runs on, for a session's transcript and for its resume?
//
//   node main.ts                 every case that needs no second credential
//   node main.ts <case> [...]    only the named cases (see `cases` at the end)
//   SPIKE_OAUTH_TOKEN=... node main.ts login token
//                                the cases that need a real `claude setup-token`
//                                token (never printed)
//
// It runs the installed `claude` through the Agent SDK as dev-hub does, on
// Haiku, with no tools, MCP servers or user settings. Real turns: one in
// `login`, one in `still-signed-in` (up to four more in `token`). Every other
// case fails before a model answers. It makes scratch config directories in
// the temp folder, never signs in or out, never reads a stored credential,
// and at the end removes the transcripts it wrote under ~/.claude/projects
// (those of its own temp working folder only).
//
// `keychain.ts` beside this file is the second spike (ADR 0001): a secret in
// the macOS Keychain through the `security` command.
//
// Throwaway. The spec is docs/specs/accounts.md.
//
// Findings (2026-11-27, Claude Code 2.1.331, SDK 0.3.325, Haiku, macOS; the
// machine has one login, a subscription in ~/.claude, credentials in the
// Keychain):
//
// RUN
//
// Which account `claude` runs on
// - The config directory is the login. Another CLAUDE_CONFIG_DIR is another,
//   separately signed-in `claude`: an empty one reports
//   `{ tokenSource: "none", apiProvider: "firstParty" }` at init (no email, no
//   plan), and a turn answers "Not logged in · Please run /login" as an
//   assistant message with `error: "authentication_failed"` and a result with
//   `is_error` (subtype still "success"). Nothing throws.
// - CLAUDE_CONFIG_DIR=~/.claude is NOT the default account. Set explicitly,
//   even to the default path, `claude` looks up a different Keychain entry
//   and its global file inside the directory: it reports not signed in and
//   writes a first-start `~/.claude/.claude.json`. The default account must
//   be run with the variable unset.
// - An init-only probe of an empty directory fills it: `.claude.json`,
//   `backups`, `plugins`, `projects`, `sessions`.
// - CLAUDE_CODE_OAUTH_TOKEN outranks the stored login: with it set, init
//   reports `tokenSource: "CLAUDE_CODE_OAUTH_TOKEN"` and NO email,
//   organization or plan, on the default directory and on an empty one alike.
//   A token needs no directory of its own and no sign-in in the one it uses.
// - A rejected token is not seen at init (init reads the environment, it asks
//   nobody). The first turn answers "Failed to authenticate. API Error: 401
//   OAuth access token is invalid.", again as an assistant message with
//   `error: "authentication_failed"` and an `is_error` result. The stored
//   login was untouched by it: the next turn without the variable ran.
// - What init names when several are present (it names sources; it doesn't say
//   which one pays, the docs' order does: ANTHROPIC_AUTH_TOKEN, then
//   ANTHROPIC_API_KEY, then apiKeyHelper, then CLAUDE_CODE_OAUTH_TOKEN, then
//   the login):
//     token + login                        tokenSource CLAUDE_CODE_OAUTH_TOKEN
//     API key + login                      tokenSource claude.ai, apiKeySource ANTHROPIC_API_KEY
//     API key + token + login              tokenSource CLAUDE_CODE_OAUTH_TOKEN, apiKeySource ANTHROPIC_API_KEY
//     ANTHROPIC_AUTH_TOKEN + token + login tokenSource ANTHROPIC_AUTH_TOKEN
//     apiKeyHelper + token + login         tokenSource CLAUDE_CODE_OAUTH_TOKEN, apiKeySource apiKeyHelper
//   So for a token account dev-hub clears ANTHROPIC_API_KEY (as today) and
//   ANTHROPIC_AUTH_TOKEN, and an `apiKeySource` in the answer still means "an
//   API key is billed instead" (a user-level apiKeyHelper outranks the token).
//   The plain login reports no `tokenSource` at all; "none" means not signed in.
//
// Transcripts and resume
// - A transcript lives in the config directory it was started under
//   (`<dir>/projects/<cwd slug>/<session id>.jsonl`). Resumed under another
//   directory the query throws "No conversation found with session ID: ...".
// - The transcript is all a resume looks for: after copying the session's
//   project folder into the other directory, the same resume got as far as
//   the credential check ("Not logged in").
// - Under a token on the same directory, a resume of the login's session
//   found the transcript and got as far as the credential check (401, the
//   token was a fake). So the lookup doesn't depend on the credential.
// - A token on an empty directory of its own writes its transcript there.
//
// What the session's own subprocesses see
// - A command hook's environment never holds CLAUDE_CODE_OAUTH_TOKEN, with
//   or without CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: Claude Code keeps it to
//   itself. CLAUDE_CONFIG_DIR is passed on (so a `claude` run from the
//   session uses the same account), unless the scrub is set, which removes
//   it; DEV_HUB_SESSION_ID and plain variables pass either way.
// - A Bash command's environment under the login: plain variables pass
//   (checked with one turn; the token case below repeats it with a token).
//
// The Keychain (keychain.ts, on a throwaway keychain file)
// - `security -i` takes its command on stdin, so a value set with
//   `add-generic-password -U ... -X <hex>` is never on a command line. Has:
//   `find-generic-password` without -w (exit 44 when absent, prints no value).
//   Read: `-w` (a value that isn't plain ASCII comes back as hex). Delete works.
// - Any other process of the same user reads the item with the same command,
//   without a prompt. The Keychain protects the value at rest, not from a
//   session that runs shell commands.
//
// NOT RUN (no second account and no token: none was made, and none found in
// the environment was used)
// - A turn on a real setup-token token: that it answers, which rate-limit
//   events it brings, and whether init then names an email or plan (with the
//   fake it named none; guild's notes say a token never says whose it is).
// - A session started on the login continued on a real token on the same
//   directory, and the reverse, with Claude remembering the earlier turn.
//   Expected to work: the resume above found the transcript, and guild ran
//   this way daily (its ADR 0018).
// - A second signed-in config directory: its email and plan at init, its
//   own usage windows, and a resume there of a copied transcript.
// - Whether Bash sees CLAUDE_CODE_OAUTH_TOKEN (hooks don't).
//   `SPIKE_OAUTH_TOKEN=<token> node main.ts login token` runs the first, the
//   second and the last of these: four small Haiku turns on that token's
//   account.

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { query, type Options, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

// The `claude` dev-hub would run: DEV_HUB_CLAUDE_PATH, else the first on PATH
// that isn't a terminal multiplexer's shim.
const claudePath =
  process.env.DEV_HUB_CLAUDE_PATH ??
  execFileSync("which", ["-a", "claude"], { encoding: "utf8" })
    .split("\n")
    .find((p) => p && !p.includes("cmux-cli-shims"))!;
const claudeVersion = execFileSync(claudePath, ["--version"], { encoding: "utf8" }).trim();

// A clean environment: nothing of the session this spike may itself run in
// (CLAUDE*, ANTHROPIC*), so each case sets exactly what it tests.
const stripped: string[] = [];
const baseEnv: Record<string, string | undefined> = {};
for (const [name, value] of Object.entries(process.env)) {
  if (/^(CLAUDE|ANTHROPIC)/.test(name) || name === "SPIKE_OAUTH_TOKEN") stripped.push(name);
  else baseEnv[name] = value;
}

const home = join(homedir(), ".claude");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-spike-accounts-")));
const cwd = join(scratch, "project");
execFileSync("mkdir", ["-p", cwd]);
const dir = (name: string) => {
  const path = join(scratch, name);
  execFileSync("mkdir", ["-p", path]);
  return path;
};
/** Shaped like a setup-token token, valid nowhere. */
const BOGUS_TOKEN = `sk-ant-oat01-${"spike".repeat(18)}AA`;

type Outcome = {
  account?: unknown;
  sessionId?: string;
  reply?: string;
  assistantError?: string;
  result?: string;
  stderr?: string;
  thrown?: string;
  limits: string[];
};

/** One `claude` through the SDK: its init answer and, with a prompt, one turn. */
async function run(
  env: Record<string, string | undefined>,
  opts: { prompt?: string; resume?: string; persist?: boolean; extra?: Partial<Options> } = {},
): Promise<Outcome> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 90_000);
  const out: Outcome = { limits: [] };
  let stderr = "";
  async function* input(): AsyncGenerator<SDKUserMessage> {
    if (opts.prompt) {
      yield {
        type: "user",
        message: { role: "user", content: opts.prompt },
        parent_tool_use_id: null,
        session_id: "",
      };
    }
    await new Promise((resolve) => abort.signal.addEventListener("abort", resolve));
  }
  try {
    const q = query({
      prompt: input(),
      options: {
        pathToClaudeCodeExecutable: claudePath,
        env: { ...baseEnv, ...env },
        cwd,
        abortController: abort,
        persistSession: opts.persist ?? false,
        settingSources: [],
        strictMcpConfig: true,
        mcpServers: {},
        tools: [],
        maxTurns: 1,
        model: "haiku",
        stderr: (text) => void (stderr += text),
        ...(opts.resume ? { resume: opts.resume } : {}),
        ...opts.extra,
      },
    });
    const init = await q.initializationResult();
    out.account = init.account;
    if (opts.prompt) {
      for await (const msg of q) {
        if (msg.type === "system" && msg.subtype === "init") out.sessionId = msg.session_id;
        if (msg.type === "rate_limit_event") {
          const i = msg.rate_limit_info;
          out.limits.push(`${i.rateLimitType}:${i.status}:${i.utilization ?? "?"}`);
        }
        if (msg.type === "assistant") {
          const text = msg.message.content
            .flatMap((b) => (b.type === "text" ? [b.text] : []))
            .join("");
          if (text) out.reply = text.slice(0, 200);
          if (msg.error) out.assistantError = msg.error;
        }
        if (msg.type === "result") {
          out.result = `${msg.subtype}${msg.is_error ? " (is_error)" : ""}${
            "result" in msg && msg.is_error ? `: ${String(msg.result).slice(0, 200)}` : ""
          }`;
          out.sessionId ??= msg.session_id;
          break;
        }
      }
    }
  } catch (error) {
    out.thrown = (error instanceof Error ? error.message : String(error)).slice(0, 400);
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
  if (stderr.trim()) out.stderr = stderr.trim().split("\n").slice(-3).join(" | ").slice(0, 400);
  return out;
}

const redact = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value ?? null, (key, v) =>
      (key === "email" || key === "organization") && typeof v === "string" ? `<${key}>` : v,
    ),
  );

function show(name: string, out: Outcome) {
  console.log(`\n## ${name}`);
  for (const [key, value] of Object.entries(out)) {
    if (value === undefined || (Array.isArray(value) && value.length === 0)) continue;
    console.log(`  ${key.padEnd(15)}`, JSON.stringify(key === "account" ? redact(value) : value));
  }
}

/** Where a config directory keeps a session's transcript, if it has it. */
function transcriptOf(configDir: string, sessionId: string): string | undefined {
  const projects = join(configDir, "projects");
  if (!existsSync(projects)) return undefined;
  for (const slug of readdirSync(projects)) {
    const file = join(projects, slug, `${sessionId}.jsonl`);
    if (existsSync(file)) return file;
  }
  return undefined;
}

const list = (path: string) =>
  existsSync(path) ? readdirSync(path).toSorted().join(" ") : "(none)";

const PROMPT = "Reply with the single word OK.";

/** A turn whose one Bash command reports which of the watched variable names its environment has. */
const bashSees = (env: Record<string, string | undefined>) =>
  run(env, {
    prompt:
      "Run exactly this with Bash and reply with only its output: " +
      "env | cut -d= -f1 | grep -E '^(CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CONFIG_DIR|SPIKE_PLAIN)$' | tr '\\n' ' '",
    extra: {
      tools: ["Bash"],
      maxTurns: 3,
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
    },
  });
let loginSession: string | undefined;

const cases: Record<string, () => Promise<void>> = {
  /** A real turn on the person's own login in ~/.claude; later cases resume it. */
  async login() {
    const out = await run({}, { prompt: PROMPT, persist: true });
    show("login: default directory, no variables", out);
    loginSession = out.sessionId;
    if (loginSession) {
      console.log("  transcript     ", transcriptOf(home, loginSession)?.replace(homedir(), "~"));
    }
  },

  /** Is CLAUDE_CONFIG_DIR=~/.claude the same account as leaving it unset? */
  async "explicit-default"() {
    // With the variable set, `claude` keeps its global file inside the directory
    // and writes a first-start one there: removed again unless it was there before.
    const stray = join(home, ".claude.json");
    const had = existsSync(stray);
    show(
      "explicit-default: CLAUDE_CONFIG_DIR=~/.claude (init only)",
      await run({ CLAUDE_CONFIG_DIR: home }),
    );
    // The closing process writes it once more on its way out.
    await new Promise((resolve) => setTimeout(resolve, 5000));
    if (!had && existsSync(stray)) {
      rmSync(stray);
      console.log("  wrote           ~/.claude/.claude.json (a first-start file; removed again)");
    }
  },

  /** What an empty, never signed-in config directory reports and answers. */
  async "empty-dir"() {
    const empty = dir("empty");
    show("empty-dir: init only", await run({ CLAUDE_CONFIG_DIR: empty }));
    show(
      "empty-dir: a turn",
      await run({ CLAUDE_CONFIG_DIR: empty }, { prompt: PROMPT, persist: true }),
    );
    console.log("  directory now  ", list(empty));
  },

  /** A session of ~/.claude resumed under another config directory. */
  async "resume-other-dir"() {
    if (!loginSession) return console.log("\n## resume-other-dir: skipped (needs `login`)");
    const other = dir("other");
    show(
      "resume-other-dir: the login session under an empty directory",
      await run(
        { CLAUDE_CONFIG_DIR: other },
        { prompt: PROMPT, persist: true, resume: loginSession },
      ),
    );
    // The same with the transcript file copied over: is the transcript all a resume needs?
    const from = transcriptOf(home, loginSession)!;
    const to = join(other, "projects", dirname(from).split("/").at(-1)!);
    cpSync(dirname(from), to, { recursive: true });
    show(
      "resume-other-dir: after copying the transcript's folder into it",
      await run(
        { CLAUDE_CONFIG_DIR: other },
        { prompt: PROMPT, persist: true, resume: loginSession },
      ),
    );
  },

  /** Which credential `claude` says it uses when several are present (init only, no turn). */
  async precedence() {
    const combos: [string, Record<string, string>, Partial<Options>?][] = [
      ["CLAUDE_CODE_OAUTH_TOKEN + login", { CLAUDE_CODE_OAUTH_TOKEN: BOGUS_TOKEN }],
      ["ANTHROPIC_API_KEY + login", { ANTHROPIC_API_KEY: "sk-ant-api03-spike" }],
      [
        "ANTHROPIC_API_KEY + CLAUDE_CODE_OAUTH_TOKEN + login",
        { ANTHROPIC_API_KEY: "sk-ant-api03-spike", CLAUDE_CODE_OAUTH_TOKEN: BOGUS_TOKEN },
      ],
      [
        "ANTHROPIC_AUTH_TOKEN + CLAUDE_CODE_OAUTH_TOKEN + login",
        { ANTHROPIC_AUTH_TOKEN: "spike-bearer", CLAUDE_CODE_OAUTH_TOKEN: BOGUS_TOKEN },
      ],
      [
        "apiKeyHelper (flag settings) + CLAUDE_CODE_OAUTH_TOKEN + login",
        { CLAUDE_CODE_OAUTH_TOKEN: BOGUS_TOKEN },
        { settings: { apiKeyHelper: "echo sk-ant-api03-spike-helper" } },
      ],
      [
        "CLAUDE_CODE_OAUTH_TOKEN + empty directory",
        { CLAUDE_CODE_OAUTH_TOKEN: BOGUS_TOKEN, CLAUDE_CONFIG_DIR: dir("token-only") },
      ],
    ];
    for (const [name, env, extra] of combos) show(`precedence: ${name}`, await run(env, { extra }));
  },

  /** A token nobody accepts: what a rejected token looks like, and whether a resume still finds the transcript. */
  async "bogus-token"() {
    show(
      "bogus-token: a turn on the default directory",
      await run({ CLAUDE_CODE_OAUTH_TOKEN: BOGUS_TOKEN }, { prompt: PROMPT, persist: true }),
    );
    if (loginSession) {
      show(
        "bogus-token: resuming the login session (default directory)",
        await run(
          { CLAUDE_CODE_OAUTH_TOKEN: BOGUS_TOKEN },
          { prompt: PROMPT, persist: true, resume: loginSession },
        ),
      );
    }
    const own = dir("token-dir");
    const out = await run(
      { CLAUDE_CODE_OAUTH_TOKEN: BOGUS_TOKEN, CLAUDE_CONFIG_DIR: own },
      { prompt: PROMPT, persist: true },
    );
    show("bogus-token: a turn on an empty directory of its own", out);
    console.log("  directory now  ", list(own));
    console.log(
      "  transcript     ",
      out.sessionId
        ? transcriptOf(own, out.sessionId)
          ? "written there"
          : "not written"
        : "no session",
    );
  },

  /** Can the session's own subprocesses (hooks, and so Bash) read the token from their environment? */
  async scrub() {
    for (const scrub of [false, true]) {
      const seen = join(scratch, `seen-${scrub ? "scrub" : "plain"}.txt`);
      const hook = `env | cut -d= -f1 | grep -E '^(CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CONFIG_DIR|SPIKE_PLAIN|DEV_HUB_SESSION_ID)$' > '${seen}'; true`;
      await run(
        {
          CLAUDE_CODE_OAUTH_TOKEN: BOGUS_TOKEN,
          CLAUDE_CONFIG_DIR: dir(`scrub-${scrub}`),
          SPIKE_PLAIN: "1",
          DEV_HUB_SESSION_ID: "spike",
          ...(scrub ? { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" } : {}),
        },
        {
          prompt: PROMPT,
          extra: {
            settings: {
              hooks: { SessionStart: [{ hooks: [{ type: "command", command: hook }] }] },
            },
          },
        },
      );
      console.log(
        `\n## scrub: a command hook's environment, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB ${scrub ? "=1" : "unset"}\n  sees           `,
        existsSync(seen)
          ? readFileSync(seen, "utf8").trim().split("\n").join(" ") || "(none of them)"
          : "(hook didn't run)",
      );
    }
  },

  /** After the bogus tokens: the stored login is untouched. Also what a Bash command's environment holds. */
  async "still-signed-in"() {
    show("still-signed-in: default directory again", await bashSees({ SPIKE_PLAIN: "1" }));
  },

  /** Needs SPIKE_OAUTH_TOKEN, a real token from `claude setup-token` (a second account's, ideally). */
  async token() {
    const token = process.env.SPIKE_OAUTH_TOKEN;
    if (!token) return console.log("\n## token: skipped (set SPIKE_OAUTH_TOKEN)");
    const env = { CLAUDE_CODE_OAUTH_TOKEN: token };
    const first = await run(env, { prompt: PROMPT, persist: true });
    show("token: a turn sharing ~/.claude (what does it report as the account?)", first);
    if (loginSession) {
      show(
        "token: resuming the login session, sharing ~/.claude",
        await run(env, {
          prompt: "Which single word did you reply with before? One word.",
          persist: true,
          resume: loginSession,
        }),
      );
    }
    if (first.sessionId) {
      show(
        "token: its session resumed on the login",
        await run(
          {},
          {
            prompt: "Which single word did you reply with before? One word.",
            persist: true,
            resume: first.sessionId,
          },
        ),
      );
    }
    const own = dir("real-token-dir");
    show(
      "token: a turn on an empty directory of its own",
      await run({ ...env, CLAUDE_CONFIG_DIR: own }, { prompt: PROMPT, persist: true }),
    );
    console.log("  directory now  ", list(own));
    show(
      "token: what a Bash command's environment holds",
      await bashSees({ ...env, SPIKE_PLAIN: "1" }),
    );
  },
};

console.log("binary         ", claudePath, `(${claudeVersion})`);
console.log("stripped       ", stripped.toSorted().join(" ") || "(nothing)");
console.log("scratch        ", scratch);

const asked = process.argv.slice(2);
const names =
  asked.length > 0
    ? asked
    : Object.keys(cases).filter((n) => n !== "token" || process.env.SPIKE_OAUTH_TOKEN);
try {
  for (const name of names) {
    const fn = cases[name];
    if (!fn) throw new Error(`no case "${name}"; cases: ${Object.keys(cases).join(", ")}`);
    await fn();
  }
} finally {
  // Only what this run wrote: the transcripts of its own temp working folder.
  const projects = join(home, "projects");
  const slug = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  const own = join(projects, slug);
  if (slug.includes("dev-hub-spike-accounts-") && existsSync(own)) {
    rmSync(own, { recursive: true });
    console.log("\nremoved        ", own.replace(homedir(), "~"));
  }
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(0);
