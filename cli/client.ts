// The CLI's and MCP server's way to the running dev-hub: its HTTP API (P4).
// Both only proxy; every rule lives in the verbs.

import type { VerbInfo } from "@dev-hub/core/server";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** A verb call's answer: the HTTP status plus dev-hub's `{ ok, output | error }`. */
export type CallResult =
  | { ok: true; output: unknown }
  | { ok: false; error: string; status: number };

/**
 * Every call is an agent's (ADR 0006): the server takes a call for the
 * person's only with a paired browser's token, which the CLI never has.
 */
export type HubClient = {
  url: string;
  verbs: () => Promise<VerbInfo[]>;
  /** `reply: "agent"` asks for what an agent's tool call gets back (the verb's agentReply). */
  call: (name: string, input: unknown, options?: { reply?: "agent" }) => Promise<CallResult>;
};

/** core/server.ts's REPLY_HEADER, spelled here so the CLI loads none of the server. */
const REPLY_HEADER = "x-devhub-reply";

/** DEV_HUB_URL, else the loopback server on DEV_HUB_PORT (5280 by default). */
export function hubUrl(env: Record<string, string | undefined>): string {
  return (env.DEV_HUB_URL ?? `http://127.0.0.1:${env.DEV_HUB_PORT ?? 5280}`).replace(/\/+$/, "");
}

/** Thrown when dev-hub can't be reached or answers something that isn't its API. */
export class HubUnreachable extends Error {}

export function createHubClient(url: string, fetchFn: Fetch = fetch): HubClient {
  async function request(path: string, init?: RequestInit): Promise<Response> {
    try {
      return await fetchFn(`${url}${path}`, init);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new HubUnreachable(`dev-hub is not reachable at ${url} (${why}); is it running?`);
    }
  }
  return {
    url,
    async verbs() {
      const res = await request("/api/verbs");
      if (!res.ok) throw new HubUnreachable(`GET /api/verbs answered ${res.status}`);
      return ((await res.json()) as { verbs: VerbInfo[] }).verbs;
    },
    async call(name, input, options = {}) {
      const res = await request(`/api/verbs/${encodeURIComponent(name)}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(options.reply ? { [REPLY_HEADER]: options.reply } : {}),
        },
        body: JSON.stringify(input ?? {}),
      });
      let body: { ok?: boolean; output?: unknown; error?: string };
      try {
        body = (await res.json()) as typeof body;
      } catch {
        return {
          ok: false,
          error: `dev-hub answered ${res.status} without JSON`,
          status: res.status,
        };
      }
      if (res.ok && body.ok) return { ok: true, output: body.output };
      return { ok: false, error: body.error ?? `failed with ${res.status}`, status: res.status };
    },
  };
}
