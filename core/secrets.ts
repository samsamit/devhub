// Core's secret store (ADR 0001): secrets the person made themselves and gave
// dev-hub (a `claude setup-token` token, an integration's API key). Server
// code reaches it as `ctx.secrets`, already kept to the feature it was handed
// to; no verb, event, log line or agent tool carries a value.
//
// - A feature never names itself: core makes each `ctx.secrets` from the
//   manifest's name (its `start` hook and `on` handlers) or from the verb's
//   name (a verb call), and stores `<feature>/<name>`. The backend below is
//   the hub's whole store; only the composition root opens one, and it lives
//   on the registry (`registry.secrets`), never on a context.
// - Backends: the macOS login Keychain through the `security` command (the
//   value goes in on stdin, never on a command line), `secrets.json` (0600) in
//   DEV_HUB_HOME, or memory (tests, `pnpm demo`). Chosen once at start-up by
//   `secretBackendKind`; a failing Keychain is an error, never a quiet switch
//   to the file.
// - A verb that takes a secret names the input field in `secret`. Agents can't
//   call such a verb, and `secretValues` + `redact` keep the value out of what
//   the call gives back (output, events, error text, the server's log).

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** What a secret value prints as, wherever it would have been written out. */
export const REDACTED = "[secret]";

/**
 * A value read from the store. It doesn't print: as a string, as JSON and in
 * Node's inspect form (console.log, an error's cause) it is `[secret]`.
 * `reveal()` is the one way to the string; call it where the value is used
 * (a process's environment, a request header) and keep the result nowhere.
 */
export class Secret {
  readonly #value: string;
  constructor(value: string) {
    this.#value = value;
  }
  reveal(): string {
    return this.#value;
  }
  toString(): string {
    return REDACTED;
  }
  toJSON(): string {
    return REDACTED;
  }
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return REDACTED;
  }
}

/** A feature's own secrets, as `ctx.secrets`. Every call may fail (a locked Keychain): show the error. */
export type Secrets = {
  /** Stores or replaces the value: printable ASCII, 1 to 1024 characters (what tokens and API keys are). */
  set: (name: string, value: string) => Promise<void>;
  /** Whether a value is stored; reads no value. */
  has: (name: string) => Promise<boolean>;
  /** Removes it; no error when absent. Nothing deletes a secret but this call. */
  delete: (name: string) => Promise<void>;
  /** The value, wrapped, or null when none is stored. Server code only: never return or emit it. */
  read: (name: string) => Promise<Secret | null>;
};

export type SecretBackendKind = "keychain" | "file" | "memory";

/** The hub's whole store, by full name (`<feature>/<name>`). Features never hold one. */
export type SecretBackend = {
  kind: SecretBackendKind;
  set: (name: string, value: string) => Promise<void>;
  has: (name: string) => Promise<boolean>;
  delete: (name: string) => Promise<void>;
  read: (name: string) => Promise<string | null>;
};

// Lowercase, so a name means the same item on every backend; no `/`, so it stays in the feature's space.
const NAME = /^[a-z0-9][a-z0-9._-]{0,127}$/;
// The Keychain prints anything else back as hex, which can't be told from a value that is
// hex; and `security -i` takes one line of about 4 KB, the value in it twice its length.
const VALUE = /^[ -~]{1,1024}$/;

/** `ctx.secrets` for one feature: the backend's names under `<feature>/`. */
export function scopedSecrets(backend: SecretBackend, feature: string): Secrets {
  const full = (name: string) => {
    if (!NAME.test(name)) {
      throw new Error(
        "a secret name is lowercase letters, digits, dots, hyphens and underscores (at most 128)",
      );
    }
    return `${feature}/${name}`;
  };
  return {
    set: async (name, value) => {
      if (!VALUE.test(value)) {
        throw new Error("a secret must be printable ASCII, 1 to 1024 characters");
      }
      await backend.set(full(name), value);
    },
    has: async (name) => backend.has(full(name)),
    delete: async (name) => backend.delete(full(name)),
    read: async (name) => {
      const value = await backend.read(full(name));
      return value === null ? null : new Secret(value);
    },
  };
}

export function memorySecretBackend(): SecretBackend {
  const values = new Map<string, string>();
  return {
    kind: "memory",
    set: async (name, value) => void values.set(name, value),
    has: async (name) => values.has(name),
    delete: async (name) => void values.delete(name),
    read: async (name) => values.get(name) ?? null,
  };
}

/** A feature's secrets in memory, for a test context made by hand: `{ db, emit, secrets: memorySecrets() }`. */
export const memorySecrets = (): Secrets => scopedSecrets(memorySecretBackend(), "test");

/** `secrets.json` in `home`, mode 0600, read at each call and written whole through a temp file. */
export function fileSecretBackend(home: string): SecretBackend {
  const file = join(home, "secrets.json");
  const load = (): Record<string, string> => {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new Error(`${file} can't be read (${(error as NodeJS.ErrnoException).code})`);
    }
    let values: unknown;
    try {
      values = JSON.parse(text);
    } catch {
      // JSON.parse quotes the text it choked on: never pass its message on.
    }
    if (typeof values !== "object" || values === null || Array.isArray(values)) {
      throw new Error(`${file} can't be read: it is not a JSON object`);
    }
    return values as Record<string, string>;
  };
  const save = (values: Record<string, string>) => {
    mkdirSync(home, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    // Always a file this call creates (`wx`), so it is 0600 from its first byte.
    rmSync(temp, { force: true });
    writeFileSync(temp, `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  };
  return {
    kind: "file",
    set: async (name, value) => save({ ...load(), [name]: value }),
    has: async (name) => Object.hasOwn(load(), name),
    delete: async (name) => {
      const { [name]: gone, ...rest } = load();
      if (gone !== undefined) save(rest);
    },
    read: async (name) => {
      const values = load();
      return Object.hasOwn(values, name) ? values[name]! : null;
    },
  };
}

/** Runs `security` with these arguments and stdin; resolves with its exit status and stdout. */
export type SecurityRun = (
  args: string[],
  input?: string,
) => Promise<{ status: number; stdout: string }>;

const SECURITY_TIMEOUT_MS = 15_000;
/**
 * `security -i` reads lines of about 4096 bytes and runs a longer one as two
 * commands, the first without what was cut off (seen for real: the keychain
 * file's name was cut, so the item went to the login Keychain). A longer
 * command is never sent.
 */
const SECURITY_LINE_MAX = 4000;
/** `security`'s exit status for "The specified item could not be found in the keychain". */
const NOT_FOUND = 44;

const security: SecurityRun = (args, input = "") =>
  new Promise((resolve, reject) => {
    // stderr is dropped: nothing `security` says is ever passed on.
    const child = spawn("/usr/bin/security", args, {
      stdio: ["pipe", "pipe", "ignore"],
      timeout: SECURITY_TIMEOUT_MS,
    });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.on("error", () => reject(new Error("the Keychain can't be used: `security` didn't run")));
    child.on("close", (code) => resolve({ status: code ?? -1, stdout }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

/** One word for `security -i`, whose parser takes double quotes and backslash escapes. */
const quoted = (word: string) => `"${word.replace(/["\\]/g, "\\$&")}"`;

/**
 * The macOS Keychain: one generic password per name, service `dev-hub:<home>`
 * (so the daily and the development instance keep apart), account the full
 * name. `run` replaces the `security` command, which is how tests stay off
 * the Keychain. `keychain` names a keychain file instead of the login one,
 * for checking by hand; the file must exist, or `security` writes to the
 * login Keychain instead.
 */
export function keychainSecretBackend(options: {
  home: string;
  service?: string;
  keychain?: string;
  run?: SecurityRun;
}): SecretBackend {
  const { keychain, run = security } = options;
  const service = options.service ?? `dev-hub:${resolve(options.home)}`;
  if (/[\n\r]/.test(service + (keychain ?? ""))) {
    throw new Error("the Keychain can't be used: the data folder's path has a line break");
  }
  const where = keychain ? [keychain] : [];
  const item = (name: string) => ["-s", service, "-a", name];
  const refused = (what: string, status: number) =>
    new Error(
      `the Keychain refused to ${what} the secret (security exit ${status}); is it unlocked?`,
    );
  return {
    kind: "keychain",
    set: async (name, value) => {
      // `security -i` reads the command from stdin, so `ps` shows only "security -i";
      // -X takes the value as hex (no quoting rules), -U replaces an existing item.
      const hex = Buffer.from(value, "utf8").toString("hex");
      const command =
        `add-generic-password -U -s ${quoted(service)} -a ${quoted(name)} -X ${hex}` +
        `${keychain ? ` ${quoted(keychain)}` : ""}\n`;
      if (Buffer.byteLength(command) > SECURITY_LINE_MAX) {
        throw new Error("the secret is too long to store in the Keychain");
      }
      const { status } = await run(["-i"], command);
      if (status !== 0) throw refused("store", status);
    },
    has: async (name) => {
      const { status } = await run(["find-generic-password", ...item(name), ...where]);
      if (status !== 0 && status !== NOT_FOUND) throw refused("look for", status);
      return status === 0;
    },
    delete: async (name) => {
      const { status } = await run(["delete-generic-password", ...item(name), ...where]);
      if (status !== 0 && status !== NOT_FOUND) throw refused("delete", status);
    },
    read: async (name) => {
      const { status, stdout } = await run([
        "find-generic-password",
        ...item(name),
        "-w",
        ...where,
      ]);
      if (status === NOT_FOUND) return null;
      if (status !== 0) throw refused("give", status);
      return stdout.replace(/\n$/, "");
    },
  };
}

/**
 * Which backend a hub uses. `asked` is DEV_HUB_SECRETS (`keychain`, `file` or
 * `memory`) and wins. Otherwise the Keychain on macOS, unless the home is a
 * scratch one (any data folder but dev-hub's own two: a live check, a demo),
 * and the file everywhere else.
 */
export function secretBackendKind(options: {
  asked?: string;
  scratch: boolean;
  platform?: NodeJS.Platform;
}): SecretBackendKind {
  const { asked, scratch, platform = process.platform } = options;
  if (asked) {
    if (asked !== "keychain" && asked !== "file" && asked !== "memory") {
      throw new Error(`DEV_HUB_SECRETS is "${asked}"; it must be keychain, file or memory`);
    }
    if (asked === "keychain" && platform !== "darwin") {
      throw new Error("DEV_HUB_SECRETS=keychain needs macOS; use file");
    }
    return asked;
  }
  return platform === "darwin" && !scratch ? "keychain" : "file";
}

/** Opens the backend `secretBackendKind` picks for the data folder `home`. */
export function openSecretBackend(options: {
  home: string;
  scratch: boolean;
  asked?: string;
  platform?: NodeJS.Platform;
}): SecretBackend {
  const kind = secretBackendKind(options);
  if (kind === "keychain") return keychainSecretBackend({ home: options.home });
  return kind === "file" ? fileSecretBackend(options.home) : memorySecretBackend();
}

/**
 * The values of a verb's secret input fields, for `redact` to hide: as given
 * in each of `inputs` (the raw input, and the parsed one, which the schema may
 * have changed) and trimmed, the longest first so one inside another is
 * hidden whole. A value in another form (encoded, escaped, cut up) is not
 * recognised: the verb must not write the secret out in any form.
 */
export function secretValues(verb: { secret?: readonly string[] }, ...inputs: unknown[]): string[] {
  const found = new Set<string>();
  for (const input of inputs) {
    if (typeof input !== "object" || input === null) continue;
    for (const field of verb.secret ?? []) {
      const value = (input as Record<string, unknown>)[field];
      if (typeof value !== "string") continue;
      for (const form of [value, value.trim()]) if (form !== "") found.add(form);
    }
  }
  return [...found].toSorted((a, b) => b.length - a.length);
}

/**
 * `value` with every occurrence of `values` in its strings replaced by
 * `[secret]`, however deep: in arrays, maps, sets, errors and objects (keys
 * too), each as a copy. `values` come longest first (`secretValues`).
 */
export function redact<T>(value: T, values: readonly string[]): T {
  if (values.length === 0) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return values.reduce((text, s) => text.replaceAll(s, REDACTED), v);
    if (typeof v !== "object" || v === null) return v;
    if (Array.isArray(v)) return v.map(walk);
    if (v instanceof Map) return new Map([...v].map(([key, item]) => [walk(key), walk(item)]));
    if (v instanceof Set) return new Set([...v].map(walk));
    if (v instanceof Error) {
      const clean = new Error(walk(v.message) as string);
      clean.stack = walk(v.stack ?? v.message) as string;
      return clean;
    }
    const entries = Object.entries(v);
    const proto: unknown = Object.getPrototypeOf(v);
    // Nothing of its own to read (a Date, a Secret): left as it is.
    if (entries.length === 0 && proto !== Object.prototype && proto !== null) return v;
    const copy: object = Object.create(proto as object | null);
    for (const [key, item] of entries) {
      Object.defineProperty(copy, walk(key) as string, {
        value: walk(item),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return copy;
  };
  return walk(value) as T;
}
