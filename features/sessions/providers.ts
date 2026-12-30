// Claude providers (docs/specs/providers.md): the ways to run `claude` that
// dev-hub starts sessions on. A provider is a name, a colour, a binary, a
// config folder, launch arguments and environment values; it holds no
// credential (how it signs in is the person's own setup). One is the default
// for new sessions; each session keeps its own and may switch between
// providers on its home folder. This file holds the contract, the table and
// the pure rules the host and the UI apply.

import type { DatabaseSync } from "@dev-hub/core";
import { z } from "zod";
import { Account } from "./chat.ts";
import { Readings } from "./pace.ts";
import { AccountState, emptyLimits, UsageLimits, type LimitWindow } from "./usage.ts";

/** The id of the provider that was "Claude's own account": no binary, no folder. */
export const OWN_PROVIDER = "own";

export const PROVIDER_COLORS = ["neutral", "info", "success", "waiting", "warning"] as const;
export const ProviderColor = z
  .enum(PROVIDER_COLORS)
  .describe(
    "The provider's tone in the UI: neutral (grey), info (blue), success (green), waiting (purple) or warning (amber).",
  );
export type ProviderColor = z.infer<typeof ProviderColor>;

export const ProviderProblem = z
  .enum(["notSignedIn", "needsBinary"])
  .nullable()
  .describe(
    "What stops turns on this provider, as last seen: notSignedIn (`claude` there has no " +
      "sign-in: the person signs in in a terminal), needsBinary (a former token account: dev-hub " +
      "keeps no tokens, so it needs a wrapper script as its binary). Null when nothing is known " +
      "to be wrong.",
  );
export type ProviderProblem = z.infer<typeof ProviderProblem>;

/** What the person sets of a provider. */
export const ProviderSettings = z.object({
  name: z.string().describe("The person's name for the provider, e.g. Work."),
  color: ProviderColor,
  binary: z
    .string()
    .nullable()
    .describe(
      "The `claude` to run, as a full path (a wrapper script that execs claude counts); null: " +
        "`claude` itself (DEV_HUB_CLAUDE_PATH, else on PATH, else on the login shell's PATH).",
    ),
  directory: z
    .string()
    .nullable()
    .describe(
      "Its Claude config folder (CLAUDE_CONFIG_DIR), as the disk names it; null: Claude's own " +
        "folder. Sessions keep their history in it and switch only between providers on it.",
    ),
  args: z
    .record(z.string(), z.string().nullable())
    .describe("Launch flags without their dashes, e.g. { debug: null }; passed as `extraArgs`."),
  env: z
    .record(z.string(), z.string())
    .describe("Environment values that aren't secret, passed to `claude`."),
});
export type ProviderSettings = z.infer<typeof ProviderSettings>;

export const ModelChoice = z.object({
  value: z.string(),
  displayName: z.string(),
  resolvedModel: z.string().nullable(),
});
export type ModelChoice = z.infer<typeof ModelChoice>;

export const ProviderSummary = ProviderSettings.extend({
  id: z.string().describe("The provider's id."),
  default: z.boolean().describe("True for the one provider new sessions start on."),
  folder: z
    .string()
    .describe("Its config folder as shown (`~` for the home folder), Claude's own resolved."),
  account: Account.nullable().describe(
    "What `claude` last reported it is signed in as (email, organization, plan, token source).",
  ),
  signedIn: z
    .boolean()
    .nullable()
    .describe("Whether `claude` can authenticate there; null: not read."),
  path: z
    .string()
    .nullable()
    .describe(
      "The program it runs now: its binary, else the user's own `claude`; null: none found.",
    ),
  version: z.string().nullable().describe("The `claude` version it runs, as last read."),
  versionNote: z
    .string()
    .nullable()
    .describe("Set when that version is out of step with dev-hub's Agent SDK."),
  models: z
    .array(ModelChoice)
    .nullable()
    .describe("The models it offers, as last read; null before it was read."),
  checkedAt: z.string().nullable().describe("ISO time of the last check."),
  problem: ProviderProblem,
  error: z.string().nullable().describe("Why it couldn't be read, if it couldn't."),
  limits: UsageLimits.describe(
    "Its usage windows as last reported; a window past its reset reads as reset.",
  ),
  limitsAt: z.string().nullable().describe("ISO time of the last usage report."),
  readings: Readings.optional().describe(
    "The last hour's usage readings by window (five_hour, seven_day, model:<name>…), for the " +
      "pace estimate; only those of this run of dev-hub, absent until there is one.",
  ),
  sessions: z.number().describe("How many sessions run on it."),
  createdAt: z.string(),
});
export type ProviderSummary = z.infer<typeof ProviderSummary>;

/** `sessions.account`'s answer: the account state of one provider, and which provider. */
export const ProviderAccountState = AccountState.extend({
  id: z.string().optional().describe("The provider's id."),
  name: z.string().optional().describe("The provider's name."),
  directory: z.string().nullable().optional().describe("Its config folder; null: Claude's own."),
  default: z.boolean().optional().describe("Whether it is the default provider."),
});
export type ProviderAccountState = z.infer<typeof ProviderAccountState>;

export type ProvidersEvent =
  /** A provider's account or usage changed, or a session switched to it. */
  | { type: "sessions.account"; state: ProviderAccountState }
  | { type: "sessions.providerUpserted"; provider: ProviderSummary }
  | { type: "sessions.providerRemoved"; id: string };

export const providerMigrations = [
  {
    // Claude accounts (LOCAL-56). No secret is stored here.
    id: "014-accounts",
    sql: `CREATE TABLE sessions_accounts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      directory TEXT,
      active INTEGER NOT NULL DEFAULT 0,
      identity TEXT,
      problem TEXT,
      limits TEXT,
      limits_at TEXT,
      created_at TEXT NOT NULL
    );
    INSERT INTO sessions_accounts (id, name, kind, active, created_at)
      VALUES ('own', 'Claude''s own', 'own', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    ALTER TABLE sessions_sessions ADD COLUMN account_id TEXT;
    ALTER TABLE sessions_sessions ADD COLUMN home_directory TEXT;`,
  },
  {
    // Accounts become providers (LOCAL-63): `active` now marks the default, Claude's own.
    // Token accounts lose their token (deleted from the secret store at the next start)
    // and wait for a wrapper script as their binary; their sessions go to Claude's own.
    id: "017-providers",
    sql: `ALTER TABLE sessions_accounts ADD COLUMN binary TEXT;
    ALTER TABLE sessions_accounts ADD COLUMN color TEXT;
    ALTER TABLE sessions_accounts ADD COLUMN args TEXT;
    ALTER TABLE sessions_accounts ADD COLUMN env TEXT;
    ALTER TABLE sessions_accounts ADD COLUMN version TEXT;
    ALTER TABLE sessions_accounts ADD COLUMN checked_at TEXT;
    CREATE TABLE sessions_token_cleanup (id TEXT PRIMARY KEY);
    INSERT INTO sessions_token_cleanup (id) SELECT id FROM sessions_accounts WHERE kind = 'token';
    UPDATE sessions_sessions SET account_id = 'own'
      WHERE home_directory IS NULL
        AND (account_id IS NULL OR account_id IN (SELECT id FROM sessions_accounts WHERE kind = 'token'));
    UPDATE sessions_accounts SET problem = 'needsBinary', directory = NULL WHERE kind = 'token';
    UPDATE sessions_accounts SET problem = NULL WHERE kind <> 'token' AND problem <> 'notSignedIn';
    UPDATE sessions_accounts SET active = (id = 'own');
    UPDATE sessions_accounts SET name = 'Claude' WHERE id = 'own' AND name = 'Claude''s own';
    UPDATE sessions_accounts SET kind = 'claude';`,
  },
];

type Row = {
  id: string;
  name: string;
  directory: string | null;
  active: number;
  identity: string | null;
  problem: string | null;
  limits: string | null;
  limits_at: string | null;
  created_at: string;
  binary: string | null;
  color: string | null;
  args: string | null;
  env: string | null;
  version: string | null;
  checked_at: string | null;
  sessions: number;
};

/** What is stored of a provider: its summary but what only this run knows. */
export type StoredProvider = Omit<
  ProviderSummary,
  "error" | "folder" | "path" | "versionNote" | "readings"
>;

const Identity = z.object({
  account: Account.nullable(),
  signedIn: z.boolean().nullable(),
  models: z.array(ModelChoice).nullable().optional(),
});

function parsed<T>(schema: z.ZodType<T>, json: string | null, fallback: T): T {
  if (!json) return fallback;
  try {
    return schema.safeParse(JSON.parse(json)).data ?? fallback;
  } catch {
    return fallback;
  }
}

function fromRow(row: Row): StoredProvider {
  const identity = parsed(Identity, row.identity, { account: null, signedIn: null });
  return {
    id: row.id,
    name: row.name,
    color: ProviderColor.safeParse(row.color).data ?? "neutral",
    binary: row.binary,
    directory: row.directory,
    args: parsed(ProviderSettings.shape.args, row.args, {}),
    env: parsed(ProviderSettings.shape.env, row.env, {}),
    default: row.active === 1,
    account: identity.account,
    signedIn: identity.signedIn,
    models: identity.models ?? null,
    version: row.version,
    checkedAt: row.checked_at,
    problem: ProviderProblem.safeParse(row.problem).data ?? null,
    limits: datedLimits(parsed(UsageLimits, row.limits, emptyLimits), row.limits_at),
    limitsAt: row.limits_at,
    sessions: row.sessions,
    createdAt: row.created_at,
  };
}

const SELECT = `SELECT a.*, (SELECT count(*) FROM sessions_sessions s
    WHERE s.account_id = a.id AND s.parent_id IS NULL) AS sessions
  FROM sessions_accounts a`;

/** The providers table behind one small API. */
export function createProviderStore(db: DatabaseSync) {
  const all = (): StoredProvider[] =>
    (
      db.prepare(`${SELECT} ORDER BY (a.id = 'own') DESC, a.created_at, a.rowid`).all() as Row[]
    ).map(fromRow);
  const get = (id: string): StoredProvider | undefined => {
    const row = db.prepare(`${SELECT} WHERE a.id = ?`).get(id) as Row | undefined;
    return row && fromRow(row);
  };
  const json = (value: unknown) => JSON.stringify(value);
  return {
    all,
    get,
    /** The default provider; the first one when the table says otherwise. */
    byDefault(): StoredProvider | undefined {
      const providers = all();
      return providers.find((p) => p.default) ?? providers[0];
    },
    add(id: string, settings: ProviderSettings, at: string): void {
      db.prepare(
        `INSERT INTO sessions_accounts
           (id, name, kind, directory, active, binary, color, args, env, created_at)
         VALUES (?, ?, 'claude', ?, 0, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        settings.name,
        settings.directory,
        settings.binary,
        settings.color,
        json(settings.args),
        json(settings.env),
        at,
      );
    },
    update(id: string, s: ProviderSettings): void {
      db.prepare(
        `UPDATE sessions_accounts SET name = ?, directory = ?, binary = ?, color = ?, args = ?,
           env = ? WHERE id = ?`,
      ).run(s.name, s.directory, s.binary, s.color, json(s.args), json(s.env), id);
    },
    checked(
      id: string,
      read: { account: Account | null; signedIn: boolean | null; models: ModelChoice[] | null },
      version: string | null,
      at: string,
    ): void {
      db.prepare(
        "UPDATE sessions_accounts SET identity = ?, version = ?, checked_at = ? WHERE id = ?",
      ).run(json(read), version, at, id);
    },
    setProblem(id: string, problem: ProviderProblem): void {
      db.prepare("UPDATE sessions_accounts SET problem = ? WHERE id = ?").run(problem, id);
    },
    setLimits(id: string, limits: UsageLimits, at: string): void {
      db.prepare("UPDATE sessions_accounts SET limits = ?, limits_at = ? WHERE id = ?").run(
        json(limits),
        at,
        id,
      );
    },
    makeDefault(id: string): void {
      db.prepare("UPDATE sessions_accounts SET active = (id = ?)").run(id);
    },
    remove(id: string): void {
      db.prepare("DELETE FROM sessions_accounts WHERE id = ?").run(id);
    },
    /** The provider a session runs on and its home folder (null: Claude's own). */
    sessionOn(sessionId: string, providerId: string, homeDirectory: string | null): void {
      db.prepare(
        "UPDATE sessions_sessions SET account_id = ?, home_directory = ? WHERE id = ?",
      ).run(providerId, homeDirectory, sessionId);
    },
    /** Former token accounts whose token is still to be deleted from the secret store. */
    tokensToDelete: () =>
      (db.prepare("SELECT id FROM sessions_token_cleanup").all() as { id: string }[]).map(
        (r) => r.id,
      ),
    tokenDeleted(id: string): void {
      db.prepare("DELETE FROM sessions_token_cleanup WHERE id = ?").run(id);
    },
  };
}

export type ProviderStore = ReturnType<typeof createProviderStore>;

/** What `providerOf` needs of a session. */
export type SessionHome = {
  /** Claude Code's session id: null until a transcript exists. */
  claudeSessionId: string | null;
  /** The provider it runs on, if any. */
  accountId?: string | null;
  /** The config folder holding its transcript; null: Claude's own. */
  homeDirectory?: string | null;
};

type Placed = Pick<ProviderSummary, "id" | "directory" | "default">;

/**
 * The rule (spec, section 3). Not started: its own provider, else the
 * default. Started: its own provider while that one is on its home folder;
 * else the default if it is there, else the first provider there; else the
 * reason it can't continue.
 */
export function providerOf<P extends Placed>(
  session: SessionHome,
  providers: readonly P[],
): { provider: P; reason?: undefined } | { provider?: undefined; reason: string } {
  const own = providers.find((p) => p.id === session.accountId);
  const byDefault = providers.find((p) => p.default) ?? providers[0];
  if (!session.claudeSessionId) {
    const chosen = own ?? byDefault;
    return chosen ? { provider: chosen } : { reason: "dev-hub has no Claude provider to run on" };
  }
  const home = session.homeDirectory ?? null;
  const there = (p: P | undefined) => p !== undefined && p.directory === home;
  if (there(own)) return { provider: own! };
  if (there(byDefault)) return { provider: byDefault! };
  const other = providers.find(there);
  if (other) return { provider: other };
  return {
    reason:
      `This session's history is in ${home ?? "Claude's own folder"}, which no provider uses. ` +
      "Add a provider with that config folder in Settings → Providers to continue.",
  };
}

/** The folder a session's history is in, as shown: a provider there names it. */
export function homeText(
  session: SessionHome,
  providers: readonly Pick<ProviderSummary, "directory" | "folder">[],
): string {
  const home = session.homeDirectory ?? null;
  return providers.find((p) => p.directory === home)?.folder ?? home ?? "Claude's own folder";
}

/**
 * Why a session can't move to `target` (the folder rule, spec section 4), or
 * undefined when it can. A session not started yet has no home folder.
 */
export function switchRefusal(
  session: SessionHome,
  target: Pick<ProviderSummary, "name" | "directory" | "folder">,
  providers: readonly Pick<ProviderSummary, "directory" | "folder">[],
): string | undefined {
  if (!session.claudeSessionId || (session.homeDirectory ?? null) === target.directory) return;
  const home = homeText(session, providers);
  return (
    `Can't move this session to ${target.name}: its history is in ${home} and ${target.name} ` +
    `keeps sessions in ${target.folder}. To use ${target.name} here, clear ${target.name}'s ` +
    `config folder in Settings → Providers so it shares ${home}, or start a new session on ` +
    `${target.name}.`
  );
}

/** Whether `model` (a session's own) is among a provider's models; true while they're unknown. */
export function offers(models: readonly ModelChoice[] | null, model: string | null): boolean {
  if (model === null || models === null) return true;
  return models.some((m) => m.value === model || m.resolvedModel === model);
}

/**
 * The environment `claude` gets on a provider (spec, section 2), from the
 * one dev-hub runs in: no `ANTHROPIC_API_KEY` (billed instead of the plan,
 * D6) and no `DEV_HUB_SECRETS`; with a config folder, that folder and no
 * inherited token that would outrank its sign-in; then the provider's own.
 */
export function providerEnv(
  provider: Pick<ProviderSettings, "directory" | "env">,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  return {
    ...base,
    ANTHROPIC_API_KEY: undefined,
    DEV_HUB_SECRETS: undefined,
    ...(provider.directory
      ? {
          CLAUDE_CONFIG_DIR: provider.directory,
          ANTHROPIC_AUTH_TOKEN: undefined,
          CLAUDE_CODE_OAUTH_TOKEN: undefined,
        }
      : {}),
    ...provider.env,
  };
}

/** What a `claude` process was launched with: a later change restarts an idle one. */
export const launchKey = (p: Pick<ProviderSettings, "binary" | "directory" | "args" | "env">) =>
  JSON.stringify([p.binary, p.directory, p.args, p.env]);

const CREDENTIAL_NAMES = new Set([
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
]);
const CREDENTIAL_SUFFIX = /_(TOKEN|SECRET|PASSWORD|API_KEY)$/i;
/** `sk-ant-…`, or a long run of letters and digits with both in it. */
const looksLikeCredential = (value: string) =>
  /^sk-ant-/i.test(value) ||
  (/^[A-Za-z0-9_+=.-]{32,}$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value));

export const WRAPPER_HINT =
  "dev-hub keeps no Claude credential. Put it in a wrapper script and name the script as the " +
  'binary: a script that reads the token (e.g. from your keychain), exports it and ends with `exec claude "$@"`.';

/** Why a provider's environment can't be kept (a credential, or the config folder), if it can't. */
export function envRefusal(env: Record<string, string>): string | undefined {
  for (const [name, value] of Object.entries(env)) {
    if (name === "CLAUDE_CONFIG_DIR") {
      return "CLAUDE_CONFIG_DIR is the provider's config folder: set it there, not in its environment.";
    }
    if (CREDENTIAL_NAMES.has(name) || CREDENTIAL_SUFFIX.test(name) || looksLikeCredential(value)) {
      return `${name} looks like a credential. ${WRAPPER_HINT}`;
    }
  }
}

/**
 * Flags dev-hub sets itself on every launch: a provider's own would undo how
 * the host runs a session (its permission mode, its guard on dev-hub's tools,
 * its resume, its stream).
 */
const HOST_FLAGS = new Set([
  "permission-mode",
  "dangerously-skip-permissions",
  "allow-dangerously-skip-permissions",
  "permission-prompt-tool",
  "settings",
  "setting-sources",
  "mcp-config",
  "strict-mcp-config",
  "resume",
  "continue",
  "c",
  "session-id",
  "fork-session",
  "print",
  "p",
  "input-format",
  "output-format",
  "model",
  "allowedTools",
  "allowed-tools",
  "disallowedTools",
  "disallowed-tools",
  "tools",
  "agent",
  "agents",
  "plugin-dir",
]);

/** Why a provider's launch flags can't be kept (one the host sets itself), if they can't. */
export function argsRefusal(args: Record<string, string | null>): string | undefined {
  const owned = Object.keys(args).find((flag) => HOST_FLAGS.has(flag));
  if (owned) {
    return `--${owned} is set by dev-hub for each session (its mode, model, tools and resume); leave it out of the provider's arguments.`;
  }
}

/** "claude 2.1.M is out of step …" when `version` isn't the 2.1.N that SDK 0.3.N bundles. */
export function versionNote(version: string | null, sdkVersion: string): string | null {
  const sdk = /^0\.3\.(\d+)/.exec(sdkVersion)?.[1];
  const cli = /^2\.1\.(\d+)/.exec(version ?? "")?.[1];
  if (!version || !sdk || cli === sdk) return null;
  return `claude ${version} is out of step with dev-hub's Agent SDK ${sdkVersion} (made for 2.1.${sdk}).`;
}

/** A window past its reset time reads as reset, not as its old reading. */
export function currentWindow<W extends LimitWindow>(w: W | null, nowMs: number): W | null {
  if (!w?.resetsAt || Date.parse(w.resetsAt) > nowMs) return w;
  return { ...w, utilization: null, resetsAt: null, status: "allowed", reset: true };
}

export const currentLimits = (limits: UsageLimits, nowMs: number): UsageLimits => ({
  fiveHour: currentWindow(limits.fiveHour, nowMs),
  sevenDay: currentWindow(limits.sevenDay, nowMs),
  scoped: limits.scoped.map((w) => currentWindow(w, nowMs)!),
});

/** Stored before windows kept their own time: each takes the provider's last report time. */
export function datedLimits(limits: UsageLimits, at: string | null): UsageLimits {
  const dated = <W extends LimitWindow>(w: W | null): W | null =>
    w && w.readAt === null && at !== null ? { ...w, readAt: at } : w;
  return {
    fiveHour: dated(limits.fiveHour),
    sevenDay: dated(limits.sevenDay),
    scoped: limits.scoped.map((w) => dated(w)!),
  };
}
