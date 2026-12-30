// The MCP servers Claude Code lists for a config folder and a place (a
// project's folder, or user-wide), kept in memory and read with a probe only
// when a list is opened without one, on Refresh and after a change
// (docs/specs/mcp-servers.md 2). One service per host.

import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { VerbFailure } from "@dev-hub/core";
import { randomUUID } from "node:crypto";
import { safeAuthUrl } from "./address.ts";
import { checkedConfig, type Scope } from "./config.ts";
import { rowsOf, type McpFlow, type McpList } from "./rows.ts";
import type { McpHost, McpQuery } from "./seam.ts";

/** dev-hub's own in-process server: never listed, switched or reconnected. */
const OWN_SERVER = "devhub";

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stopping = () => new VerbFailure("dev-hub is stopping");
    if (signal.aborted) return reject(stopping());
    const onAbort = () => {
      clearTimeout(timer);
      reject(stopping());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });

export function createMcp(host: McpHost) {
  const cache = new Map<string, McpList>();
  const running = new Map<string, Promise<McpList>>();
  /** Raised when a change starts and ends: a probe that began before it must not overwrite its result. */
  const generation = new Map<string, number>();
  const chains = new Map<string, Promise<unknown>>();
  /** Sign-ins, one per (config folder, server): the newest replaces the one before. */
  type Flow = McpFlow & {
    folder: string;
    providerId: string;
    projectId: string | null;
    server: string;
    stop: AbortController;
    query?: McpQuery;
  };
  const flows = new Map<string, Flow>();
  /** A project's or local server is its project's own; the others are the user's, whichever place shows them. */
  const flowKey = (folder: string, scope: string, projectId: string | null, server: string) =>
    `${folder}\0${scope === "project" || scope === "local" ? (projectId ?? "") : ""}\0${server}`;
  const cachedScope = (folder: string, projectId: string | null, server: string) =>
    cache.get(keyOf(folder, projectId))?.servers.find((r) => r.name === server)?.scope ?? "user";
  const open = (id: string) =>
    [...flows.values()].find((f) => f.id === id && f.state === "waiting");
  const canSignIn = (q: McpQuery) =>
    typeof q.mcpAuthenticate === "function" && typeof q.mcpClearAuth === "function";
  const keyOf = (folder: string, projectId: string | null) => `${folder}\0${projectId ?? ""}`;
  const generationOf = (key: string) => generation.get(key) ?? 0;
  const bump = (key: string) => generation.set(key, generationOf(key) + 1);
  /** Every list of the folder, read or being read, is older once a change is made to it. */
  function raiseFolder(folder: string) {
    const mine = (k: string) => k.startsWith(`${folder}\0`);
    for (const k of new Set([...cache.keys(), ...running.keys(), ...generation.keys()])) {
      if (!mine(k)) continue;
      bump(k);
      running.delete(k);
    }
  }

  /** Runs `task` after the changes before it on the same config folder. */
  function serial<T>(folder: string, task: () => Promise<T>): Promise<T> {
    const run = (chains.get(folder) ?? Promise.resolve()).catch(() => undefined).then(task);
    chains.set(folder, run);
    return run;
  }

  /** The servers' status once none is pending, or when the wait is over. */
  async function settled(query: McpQuery, signal: AbortSignal): Promise<McpServerStatus[]> {
    const until = Date.now() + host.waitMs;
    for (;;) {
      const statuses = await query.mcpServerStatus();
      if (!statuses.some((s) => s.status === "pending") || Date.now() >= until) return statuses;
      await sleep(host.pollMs, signal);
    }
  }

  /**
   * Keeps a list and tells the browser, once per provider that shares the folder: unless a
   * change started since the probe did (`at` is the list's generation then), whose result is older.
   */
  function keep(
    providerId: string,
    projectId: string | null,
    statuses: McpServerStatus[],
    at: number,
    signInAvailable: boolean,
  ) {
    const place = host.place(providerId);
    const key = keyOf(place.folder, projectId);
    const list: McpList = {
      checkedAt: new Date().toISOString(),
      servers: rowsOf(statuses, host.env(providerId)),
      signInAvailable,
    };
    if (generationOf(key) !== at) return view(place.folder, list, projectId);
    cache.set(key, list);
    // A sign-in that ended has shown its result once a list is read after it.
    for (const [k, f] of flows)
      if (f.folder === place.folder && f.state !== "waiting") flows.delete(k);
    announce(place, projectId, list);
    return view(place.folder, list, projectId);
  }

  /** A list with the folder's sign-ins in its rows. */
  function view(folder: string, list: McpList, projectId: string | null): McpList {
    return {
      ...list,
      servers: list.servers.map((row) => {
        const f = flows.get(flowKey(folder, row.scope, projectId, row.name));
        return f ? { ...row, flow: { id: f.id, state: f.state, reason: f.reason } } : row;
      }),
    };
  }

  function announce(
    place: { folder: string; sharing: string[] },
    projectId: string | null,
    list: McpList,
  ) {
    for (const id of place.sharing) {
      host.emit({
        type: "sessions.mcpListed",
        providerId: id,
        projectId,
        list: view(place.folder, list, projectId),
      });
    }
  }

  /** Tells the browser every cached list of the folder, after a sign-in changed state. */
  function announceFlows(providerId: string) {
    const place = host.place(providerId);
    for (const [key, list] of cache) {
      if (!key.startsWith(`${place.folder}\0`)) continue;
      const projectId = key.slice(place.folder.length + 1) || null;
      announce(place, projectId, list);
    }
  }

  /** Starts a probe of its own; a running one for the same list is not joined. */
  function start(providerId: string, projectId: string | null): Promise<McpList> {
    const key = keyOf(host.place(providerId).folder, projectId);
    const at = generationOf(key);
    const pending: Promise<McpList> = host
      .probe(providerId, projectId, async (query, signal) =>
        keep(providerId, projectId, await settled(query, signal), at, canSignIn(query)),
      )
      .finally(() => {
        if (running.get(key) === pending) running.delete(key);
      });
    running.set(key, pending);
    return pending;
  }

  /** Reads the list with a probe (one at a time per list). */
  function probe(providerId: string, projectId: string | null): Promise<McpList> {
    const key = keyOf(host.place(providerId).folder, projectId);
    return running.get(key) ?? start(providerId, projectId);
  }

  /**
   * Runs a `claude mcp` change on the config folder, one at a time with the others, then drops
   * the cached lists of the folder and reads the place afresh. A failure is a fixed sentence:
   * the CLI's own words can echo the config.
   */
  function change(
    providerId: string | undefined,
    projectId: string | null,
    scope: Scope,
    failed: string,
    args: string[],
    stdin: string | undefined,
    hint: string,
    check?: () => void,
  ): Promise<McpList> {
    if (scope !== "user" && !projectId) {
      throw new VerbFailure(`a ${scope} server belongs to a project: name one`);
    }
    const place = host.place(providerId);
    const key = keyOf(place.folder, projectId);
    return serial(place.folder, async () => {
      check?.();
      raiseFolder(place.folder);
      try {
        const ok = await host.command(place.providerId, projectId, args, stdin);
        if (!ok) throw new VerbFailure(`Claude Code ${failed}: ${hint}`);
      } finally {
        // Again at the end: a probe that began meanwhile has read the folder half-changed.
        raiseFolder(place.folder);
      }
      // The other places of the folder that were read are read again in the background, and
      // tell the browser when done; this place is read before the verb answers.
      for (const other of cache.keys()) {
        if (other === key || !other.startsWith(`${place.folder}\0`)) continue;
        void start(place.providerId, other.slice(place.folder.length + 1) || null).catch(
          () => undefined,
        );
      }
      return await start(place.providerId, projectId);
    });
  }

  return {
    /**
     * The cached list, probed first on `refresh` or without a cache. `cacheOnly` (an agent):
     * never probes, since a probe starts the user's servers; null with no cache.
     */
    async list(
      providerId: string | undefined,
      projectId: string | null,
      refresh: boolean,
      cacheOnly: boolean,
    ): Promise<McpList | null> {
      const place = host.place(providerId);
      const cached = cache.get(keyOf(place.folder, projectId));
      const shown = cached && view(place.folder, cached, projectId);
      if (cacheOnly) return shown ?? null;
      if (cached && !refresh) return shown!;
      return await probe(place.providerId, projectId);
    },

    /**
     * Switches a server on or off for a project, one change at a time per config folder: in a
     * probe, which makes Claude Code save it, then in the live sessions that hold the user's
     * servers; the probe's own answer is the list.
     */
    setEnabled(
      providerId: string | undefined,
      projectId: string,
      server: string,
      enabled: boolean,
    ): Promise<McpList> {
      const place = host.place(providerId);
      const key = keyOf(place.folder, projectId);
      return serial(place.folder, async () => {
        bump(key);
        const at = generationOf(key);
        try {
          const list = await host.probe(place.providerId, projectId, async (query, signal) => {
            const before = await settled(query, signal);
            if (
              server === OWN_SERVER ||
              !before.some((s) => s.name === server && s.source !== "sdk")
            ) {
              throw new VerbFailure(`there is no MCP server named "${server}" in this project`);
            }
            // Switching on connects the server, so one that can't start makes the request fail
            // though the choice was saved: the list read after says what holds.
            await query.toggleMcpServer(server, enabled).catch(() => undefined);
            const after = await settled(query, signal);
            const now = after.find((s) => s.name === server)?.status;
            if ((now === "disabled") === enabled) {
              throw new VerbFailure(
                `Claude Code couldn't switch "${server}" ${enabled ? "on" : "off"}`,
              );
            }
            return keep(place.providerId, projectId, after, at, canSignIn(query));
          });
          await host.each(place.folder, projectId, (q) => q.toggleMcpServer(server, enabled));
          return list;
        } finally {
          bump(key);
        }
      });
    },

    /**
     * Connects a server again in the live sessions, then reads the list afresh with a probe of
     * its own. With no project the other places on the folder are read again next time.
     */
    async reconnect(
      providerId: string | undefined,
      projectId: string | null,
      server: string,
    ): Promise<McpList> {
      if (server === OWN_SERVER) throw new VerbFailure("dev-hub's own server isn't managed here");
      const place = host.place(providerId);
      const key = keyOf(place.folder, projectId);
      if (projectId === null) {
        for (const other of cache.keys()) {
          if (other.startsWith(`${place.folder}\0`) && other !== key) {
            cache.delete(other);
            bump(other);
          }
        }
      }
      bump(key);
      try {
        await host.each(place.folder, projectId, (q) => q.reconnectMcpServer(server));
        return await start(place.providerId, projectId);
      } finally {
        bump(key);
      }
    },

    /**
     * Starts the sign-in to a remote server: a probe held open (up to the flow's time) that asks
     * Claude Code for the address the person opens in a browser, then watches the server until
     * it connects. The address is only in this answer, and only when it is one a browser may be
     * sent to. A second sign-in for the server replaces the first.
     */
    async signIn(
      providerId: string | undefined,
      projectId: string | null,
      server: string,
    ): Promise<{ flowId: string; authUrl: string | null; done: boolean }> {
      if (server === OWN_SERVER) throw new VerbFailure("dev-hub's own server isn't managed here");
      const place = host.place(providerId);
      let fk = flowKey(
        place.folder,
        cachedScope(place.folder, projectId, server),
        projectId,
        server,
      );
      flows.get(fk)?.stop.abort();
      const flow: Flow = {
        id: randomUUID(),
        state: "waiting",
        reason: null,
        folder: place.folder,
        providerId: place.providerId,
        projectId,
        server,
        stop: new AbortController(),
      };
      flows.set(fk, flow);
      const key = keyOf(place.folder, projectId);
      let answered = false;
      let answer!: (r: { authUrl: string | null; done: boolean }) => void;
      let refuse!: (e: unknown) => void;
      const started = new Promise<{ authUrl: string | null; done: boolean }>((resolve, reject) => {
        answer = (r) => ((answered = true), resolve(r));
        refuse = reject;
      });
      const end = (state: "done" | "failed" | "expired", reason: string | null) => {
        if (flows.get(fk) !== flow) return;
        flow.state = state;
        flow.reason = reason;
        flow.query = undefined;
        announceFlows(place.providerId);
      };
      let connected = false;
      void host
        .probe(
          place.providerId,
          projectId,
          async (query, signal) => {
            // The wait starts now, so a slow start counts against it.
            const until = Date.now() + host.flowMs;
            const row = rowsOf(await query.mcpServerStatus()).find((r) => r.name === server);
            if (!row) throw new VerbFailure(`there is no MCP server named "${server}" here`);
            if (row.transport === "claudeai") {
              throw new VerbFailure(
                "a claude.ai connector signs in in claude.ai's connector settings",
              );
            }
            if (!row.signIn) throw new VerbFailure("only a remote (http or sse) server signs in");
            if (row.status !== "needs-auth" && row.status !== "failed") {
              throw new VerbFailure(`"${server}" doesn't need a sign-in`);
            }
            if (!query.mcpAuthenticate) {
              throw new VerbFailure("this Claude Code can't sign in from dev-hub");
            }
            const rekeyed = flowKey(place.folder, row.scope, projectId, server);
            if (rekeyed !== fk) {
              if (flows.get(fk) === flow) flows.delete(fk);
              flows.get(rekeyed)?.stop.abort();
              flows.set(rekeyed, flow);
              fk = rekeyed;
            }
            flow.query = query;
            const out = await query.mcpAuthenticate(server).catch(() => {
              throw new VerbFailure("Claude Code couldn't start the sign-in");
            });
            if (flow.stop.signal.aborted) return;
            const info = (out && typeof out === "object" ? out : {}) as Record<string, unknown>;
            if (info.requiresUserAction === false) {
              connected = true;
              return;
            }
            const authUrl = safeAuthUrl(info.authUrl);
            if (!authUrl) {
              answer({ authUrl: null, done: false });
              return end("failed", "Claude Code gave a sign-in address dev-hub won't open.");
            }
            answer({ authUrl, done: false });
            announceFlows(place.providerId);
            const own = AbortSignal.any([signal, flow.stop.signal]);
            for (;;) {
              const now = (await query.mcpServerStatus()).find((s) => s.name === server);
              if (now?.status === "connected") {
                connected = true;
                return;
              }
              if (row.status === "needs-auth" && now?.status === "failed" && now.error) {
                return end("failed", "The server couldn't be reached after signing in.");
              }
              if (Date.now() >= until) {
                return end("expired", "The sign-in wasn't finished in time.");
              }
              await sleep(host.flowPollMs, own);
            }
          },
          { holdMs: host.flowMs, signal: flow.stop.signal },
        )
        .then(async () => {
          if (!connected || flow.stop.signal.aborted || flows.get(fk) !== flow) return;
          // Read the list afresh (the one before the sign-in is old), tell the sessions
          // that still see the server down, and only then say it is done.
          await serial(place.folder, async () => {
            bump(key);
            try {
              await start(place.providerId, projectId);
            } finally {
              bump(key);
            }
          }).catch(() => undefined);
          await host.each(place.folder, projectId, async (q) => {
            const mine = (await q.mcpServerStatus()).find((s) => s.name === server)?.status;
            if (mine === "needs-auth" || mine === "failed") await q.reconnectMcpServer(server);
          });
          end("done", null);
          if (!answered) answer({ authUrl: null, done: true });
        })
        .catch((error: unknown) => {
          if (!answered) {
            return refuse(
              error instanceof VerbFailure
                ? error
                : new VerbFailure("Claude Code couldn't start the sign-in"),
            );
          }
          if (flow.stop.signal.aborted) return;
          end("failed", "The sign-in stopped before it finished.");
        })
        .finally(() => {
          if (!answered) refuse(new VerbFailure("the sign-in ended before it started"));
        });
      try {
        return { flowId: flow.id, ...(await started) };
      } catch (error) {
        if (flows.get(fk) === flow) flows.delete(fk);
        throw error;
      }
    },

    /**
     * Adds a server to a scope through `claude mcp add-json`, the JSON on standard input only
     * (it can hold keys and tokens), then reads the place afresh. Running sessions don't load it.
     */
    add(
      providerId: string | undefined,
      projectId: string | null,
      scope: Scope,
      name: string,
      config: string,
    ): Promise<McpList> {
      if (name === OWN_SERVER) throw new VerbFailure("dev-hub's own server isn't managed here");
      const json = checkedConfig(config);
      return change(
        providerId,
        projectId,
        scope,
        `didn't add ${name}`,
        ["mcp", "add-json", "-s", scope, name, "-"],
        json,
        `a server of that name may already be in that scope`,
      );
    },

    /** Removes a user, project or local server through `claude mcp remove`, then reads the place afresh. */
    remove(
      providerId: string | undefined,
      projectId: string | null,
      scope: Scope,
      name: string,
    ): Promise<McpList> {
      if (name === OWN_SERVER) throw new VerbFailure("dev-hub's own server isn't managed here");
      // Checked in the change's turn: the list may be re-read by the change before it.
      const check = () => {
        const place = host.place(providerId);
        const row = cache.get(keyOf(place.folder, projectId))?.servers.find((r) => r.name === name);
        if (row && row.removable !== scope) {
          throw new VerbFailure(`"${name}" comes from ${row.scope}, not from ${scope}`);
        }
      };
      return change(
        providerId,
        projectId,
        scope,
        `didn't remove ${name}`,
        ["mcp", "remove", "-s", scope, name],
        undefined,
        `it may not be in that scope`,
        check,
      );
    },

    /** Hands Claude Code the address the browser landed on (for a browser on another machine). */
    async signInCallback(flowId: string, url: string): Promise<void> {
      const flow = open(flowId);
      if (!flow?.query?.mcpSubmitOAuthCallbackUrl) {
        throw new VerbFailure("no sign-in is waiting for that address");
      }
      try {
        await flow.query.mcpSubmitOAuthCallbackUrl(flow.server, url);
      } catch {
        // Its message could carry the address, which holds the sign-in's code.
        throw new VerbFailure("Claude Code didn't accept that address");
      }
    },

    /** Gives a waiting sign-in up: its probe closes. */
    signInCancel(flowId: string): void {
      for (const [key, flow] of flows) {
        if (flow.id !== flowId) continue;
        flow.stop.abort();
        flows.delete(key);
        announceFlows(flow.providerId);
      }
    },

    /** Clears the saved sign-in of a remote server, then reads the list afresh. */
    signOut(providerId: string | undefined, projectId: string | null, server: string) {
      if (server === OWN_SERVER) throw new VerbFailure("dev-hub's own server isn't managed here");
      const place = host.place(providerId);
      const key = keyOf(place.folder, projectId);
      return serial(place.folder, async () => {
        bump(key);
        const at = generationOf(key);
        try {
          return await host.probe(place.providerId, projectId, async (query, signal) => {
            const row = rowsOf(await query.mcpServerStatus()).find((r) => r.name === server);
            if (!row?.signIn) throw new VerbFailure(`"${server}" isn't a remote server`);
            if (!query.mcpClearAuth)
              throw new VerbFailure("this Claude Code can't sign out from dev-hub");
            await query.mcpClearAuth(server).catch(() => {
              throw new VerbFailure("Claude Code couldn't sign out");
            });
            const waiting = flowKey(place.folder, row.scope, projectId, server);
            flows.get(waiting)?.stop.abort();
            flows.delete(waiting);
            return keep(
              place.providerId,
              projectId,
              await settled(query, signal),
              at,
              canSignIn(query),
            );
          });
        } finally {
          bump(key);
        }
      });
    },
  };
}

const services = new WeakMap<McpHost, ReturnType<typeof createMcp>>();
/** The one service of a host. */
export const mcpOf = (host: McpHost) => {
  let service = services.get(host);
  if (!service) services.set(host, (service = createMcp(host)));
  return service;
};
