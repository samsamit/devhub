// The person's own `gh` (pr-state.md 4; fetch.ts has the one git command that reaches
// GitHub): dev-hub runs only `gh api graphql` with read-only
// queries, two REST GETs (a PR's files, ticket-page.md 7; a file's contents for media in a
// PR's text, pr-media.md 3), `gh auth status`, and the fixed
// mutations of write.ts (ADR 0009, 0019; the review's on standard input), as a child process with no shell and a 20 s timeout. It
// stores no GitHub credential and never reads gh's token. Tests and the demo inject the
// fake (fake-gh.ts); the real runner refuses to run under Vitest.

import { execFile } from "node:child_process";

/** What a run of `gh` or `git` gave back. */
export type RunResult = { code: number; stdout: string; stderr: string };
/**
 * Runs `gh` (or `git`) with these arguments, and `stdin` on its standard input when given (only
 * write.ts's review mutation passes one); rejects with `code: "ENOENT"` when it isn't installed.
 */
export type Runner = (args: string[], options?: { stdin?: string }) => Promise<RunResult>;

const TIMEOUT_MS = 20_000;

function run(command: string, args: string[], stdin?: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      { timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, shell: false },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        if (code === "ENOENT") return reject(error);
        resolve({ code: typeof code === "number" ? code : error ? 1 : 0, stdout, stderr });
      },
    );
    // A child that exits before reading all of it closes the pipe: its exit code says why.
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin ?? "");
  });
}

/** The person's installed `gh`; nothing under test may reach it. */
export const realGh: Runner = (args, options) => {
  if (process.env.VITEST) throw new Error("a test must inject the fake gh");
  return run("gh", args, options?.stdin);
};

/** `git`, for reading a project folder's remotes; local and read-only. */
export const realGit: Runner = (args) => run("git", args);

/** Why a call to GitHub didn't give an answer (pr-state.md 4's table). */
export type Failure =
  | { kind: "missing" }
  | { kind: "signedOut" }
  | { kind: "noAccess"; login?: string }
  | { kind: "sso"; org?: string }
  | { kind: "rateLimited"; until: number }
  | { kind: "network"; detail: string };

export class GhError extends Error {
  failure: Failure;
  constructor(failure: Failure) {
    super(failure.kind);
    this.failure = failure;
  }
}

/** GitHub's own count of the GraphQL budget, read from every answer. */
export type Budget = { cost: number; remaining: number; resetAt: number };

/** `gh api -i` prints the status line and headers before the body. */
function parseIncluded(stdout: string): {
  status: number | null;
  headers: Map<string, string>;
  body: string;
} {
  const headers = new Map<string, string>();
  const match = /^HTTP\/[\d.]+ (\d{3})[^\n]*\n/.exec(stdout);
  if (!match) return { status: null, headers, body: stdout };
  const split = stdout.search(/\r?\n\r?\n/);
  const head = split < 0 ? stdout : stdout.slice(0, split);
  const body = split < 0 ? "" : stdout.slice(split).trimStart();
  for (const line of head.split(/\r?\n/).slice(1)) {
    const colon = line.indexOf(":");
    if (colon > 0)
      headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return { status: Number(match[1]), headers, body };
}

export type GraphQLError = { type?: string; message?: string; path?: unknown[] };

/** Runs one `gh api` call; a missing gh, a failed start and a signed-out gh are GhErrors. */
export async function callGh(gh: Runner, args: string[], stdin?: string): Promise<RunResult> {
  let result: RunResult;
  try {
    result = await (stdin === undefined ? gh(args) : gh(args, { stdin }));
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") throw new GhError({ kind: "missing" });
    throw new GhError({ kind: "network", detail: String((error as Error).message ?? error) });
  }
  if (result.code === 4 || /gh auth login/.test(result.stderr)) {
    throw new GhError({ kind: "signedOut" });
  }
  return result;
}

/** `gh api -i`'s answer: status, headers and the body as JSON (undefined when it isn't). */
export function answerOf<J>(result: RunResult) {
  const { status, headers, body } = parseIncluded(result.stdout);
  let json: J | undefined;
  try {
    json = body ? (JSON.parse(body) as J) : undefined;
  } catch {
    json = undefined;
  }
  return { status, headers, json };
}

/** Throws the refusals any GitHub API answer may carry: signed out, rate limited, SSO. */
export function refusal(
  status: number | null,
  headers: Map<string, string>,
  message: string | undefined,
  now: number,
): void {
  if (status === 401) throw new GhError({ kind: "signedOut" });
  const retryAfter = Number(headers.get("retry-after"));
  if (
    status === 429 ||
    (status === 403 && (retryAfter > 0 || headers.get("x-ratelimit-remaining") === "0"))
  ) {
    const reset = Number(headers.get("x-ratelimit-reset")) * 1000;
    const until = retryAfter > 0 ? now + retryAfter * 1000 : reset > now ? reset : now + 60_000;
    throw new GhError({ kind: "rateLimited", until });
  }
  if (status === 403 && (headers.has("x-github-sso") || /SAML|SSO/i.test(message ?? ""))) {
    throw new GhError({ kind: "sso" });
  }
}

/** Throws the refusals a GraphQL answer's errors may carry: its rate limit, SSO. */
export function errorsRefusal(
  errors: readonly GraphQLError[],
  headers: Map<string, string>,
  now: number,
): void {
  if (errors.some((e) => e.type === "RATE_LIMITED")) {
    const reset = Number(headers.get("x-ratelimit-reset")) * 1000;
    throw new GhError({ kind: "rateLimited", until: reset > now ? reset : now + 60_000 });
  }
  if (errors.some((e) => e.type === "FORBIDDEN" && /SAML|SSO/i.test(e.message ?? ""))) {
    throw new GhError({ kind: "sso" });
  }
}

/**
 * Sends one read-only GraphQL query through `gh api graphql` and gives its data and the
 * budget left, or throws a GhError saying why not. `now` is epoch ms.
 */
export async function graphql<T>(
  gh: Runner,
  query: string,
  variables: Record<string, string | number>,
  now: number,
  /** Top-level fields whose failure (null, with an error at its path) spoils nothing else. */
  optional: readonly string[] = [],
): Promise<{ data: T; budget: Budget | null }> {
  if (!/^\s*query\b/.test(query)) throw new Error("pulls sends queries only, never a mutation");
  const args = ["api", "graphql", "-i", "-f", `query=${query}`];
  for (const [name, value] of Object.entries(variables)) {
    args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`);
  }
  const result = await callGh(gh, args);
  const { status, headers, json } = answerOf<{
    data?: T;
    errors?: GraphQLError[];
    message?: string;
  }>(result);
  refusal(status, headers, json?.message, now);
  // An id in `nodes(ids:)` GitHub can't resolve (the PR was deleted), or a PR number the repo
  // doesn't have (`repository.pullRequest`), answers null with a NOT_FOUND error at its place;
  // the rest of the answer stands, and the caller sees the null. So does an `optional`
  // field GitHub answered null with an error at its place (a search timing out), but a used-up
  // limit; an error deeper inside one still fails the whole answer.
  const errors = (json?.errors ?? []).filter(
    (e) =>
      !(
        json?.data &&
        ((e.type === "NOT_FOUND" &&
          (e.path?.[0] === "nodes" ||
            (e.path?.[0] === "repository" && (e.path?.length ?? 0) > 1))) ||
          (e.type !== "RATE_LIMITED" &&
            e.path?.length === 1 &&
            typeof e.path[0] === "string" &&
            optional.includes(e.path[0]) &&
            (json.data as Record<string, unknown>)[e.path[0]] === null))
      ),
  );
  errorsRefusal(errors, headers, now);
  if (errors.some((e) => e.type === "NOT_FOUND" && e.path?.[0] === "repository")) {
    const login = (json?.data as { viewer?: { login?: string } } | undefined)?.viewer?.login;
    throw new GhError({ kind: "noAccess", login });
  }
  if (status === null || status >= 400 || !json?.data || errors.length > 0) {
    const detail =
      errors[0]?.message ?? json?.message ?? (status ? `HTTP ${status}` : result.stderr.trim());
    throw new GhError({ kind: "network", detail: detail || `gh exited with ${result.code}` });
  }
  const limit = (json.data as { rateLimit?: { cost: number; remaining: number; resetAt: string } })
    .rateLimit;
  const budget = limit
    ? { cost: limit.cost, remaining: limit.remaining, resetAt: Date.parse(limit.resetAt) }
    : null;
  return { data: json.data, budget };
}

/**
 * The only REST paths pulls may read: one page (1 to 3, 100 a page) of a PR's changed files,
 * and one file's contents at a ref (its JSON: size and a download link, pr-media.md 3). Owner
 * and name are GitHub's characters only, path segments and the ref are percent-encoded, so no
 * `..`, `{placeholder}`, extra query or flag can ride along.
 */
const REST_PATHS = [
  /^repos\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pulls\/[1-9]\d{0,9}\/files\?per_page=100&page=[123]$/,
  /^repos\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/contents\/[A-Za-z0-9._~%-]+(?:\/[A-Za-z0-9._~%-]+)*\?ref=[A-Za-z0-9._~%-]+$/,
];

/** A file's contents path, each part percent-encoded (`!'()*` too). */
export function contentsPath(repo: string, ref: string, segments: readonly string[]): string {
  const enc = (s: string) =>
    encodeURIComponent(s).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  return `repos/${repo}/contents/${segments.map(enc).join("/")}?ref=${enc(ref)}`;
}

/**
 * Sends one read-only REST call, `gh api -i --method GET <path>`, and gives its JSON, or
 * null when GitHub answers 404 (the PR isn't there, or the account can't see the repo:
 * GitHub doesn't say which). It never passes -f, -F or --input, which would make gh send
 * a POST, and refuses every path but a PR's files page and a file's contents (REST_PATHS). Throws a GhError when
 * GitHub can't be read. REST's rate limit is its own pool, apart from GraphQL's budget;
 * a used-up limit is a `rateLimited` GhError like GraphQL's.
 */
export async function restGet<T>(gh: Runner, path: string, now: number): Promise<T | null> {
  const match = REST_PATHS.map((p) => p.exec(path)).find(Boolean);
  const climbs = (part: string) => part === "." || part.includes("..");
  const decoded = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return "..";
    }
  };
  const segments = path.split("?")[0]!.split("/").map(decoded);
  if (!match || match.slice(1, 3).some(climbs) || segments.some((s) => s === "." || s === "..")) {
    throw new Error(`pulls refuses the REST path ${JSON.stringify(path)}`);
  }
  const result = await callGh(gh, ["api", "-i", "--method", "GET", path]);
  const { status, headers, json } = answerOf<T & { message?: string }>(result);
  const message = (json as { message?: unknown } | undefined)?.message;
  refusal(status, headers, typeof message === "string" ? message : undefined, now);
  if (status === 404) return null;
  if (status === null || status >= 400 || json === undefined) {
    const detail =
      (typeof message === "string" && message) ||
      (status ? `HTTP ${status}` : result.stderr.trim());
    throw new GhError({ kind: "network", detail: detail || `gh exited with ${result.code}` });
  }
  return json;
}

/**
 * Where gh's sign-in comes from, as `gh auth status` says: "GITHUB_TOKEN" or "GH_TOKEN" when
 * a token in the environment wins over gh's own login; null otherwise or when unknown.
 */
export async function signInSource(gh: Runner): Promise<string | null> {
  try {
    const { stdout, stderr } = await gh(["auth", "status", "--hostname", "github.com"]);
    const active = `${stdout}\n${stderr}`;
    return /\(GITHUB_TOKEN\)/.test(active)
      ? "GITHUB_TOKEN"
      : /\(GH_TOKEN\)/.test(active)
        ? "GH_TOKEN"
        : null;
  } catch {
    return null;
  }
}
