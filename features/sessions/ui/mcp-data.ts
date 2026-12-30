// The MCP server lists in the browser (D13): a per-list item store fed by
// `sessions.mcpListed`, read through sessions.mcpServers while a list shows.
// A list is a provider's config folder read for a project (or user-wide). Every
// action is a verb (P4).

import {
  callVerb,
  createItemStore,
  errorText,
  listenToHub,
  observable,
  useItem,
  type HubEvent,
} from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";
import type { McpList } from "../mcp/rows.ts";
import { applyMcpEvent, listKey, type McpEntry } from "./mcp-view.ts";

export type McpLoad =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "error"; message: string };

export const mcpStore = createItemStore<McpEntry>({ apply: applyMcpEvent });
const IDLE: McpLoad = { state: "idle" };
const loads = observable<Record<string, McpLoad>>({});
const setLoad = (key: string, load: McpLoad) => loads.set({ ...loads.get(), [key]: load });

type Reply = {
  checkedAt: string | null;
  servers: McpList["servers"] | null;
  signInAvailable: boolean | null;
};

/**
 * Reads a list; `refresh` asks Claude Code again (it starts the servers). A refresh is
 * someone's own check: its failure is thrown to them; a plain read's goes to the load state.
 */
export async function loadMcp(
  providerId: string,
  projectId: string | null,
  refresh = false,
): Promise<void> {
  const key = listKey(providerId, projectId);
  setLoad(key, { state: "loading" });
  try {
    const reply = await callVerb<Reply>("sessions.mcpServers", {
      providerId,
      ...(projectId ? { projectId } : {}),
      ...(refresh ? { refresh } : {}),
    });
    if (reply.checkedAt && reply.servers) {
      mcpStore.dispatch({
        type: "sessions.mcpListed",
        providerId,
        projectId,
        list: {
          checkedAt: reply.checkedAt,
          servers: reply.servers,
          signInAvailable: reply.signInAvailable ?? false,
        },
      });
    }
    setLoad(key, { state: "idle" });
  } catch (error) {
    setLoad(key, { state: "error", message: errorText(error) });
    if (refresh) throw error;
  }
}

function onEvent(event: HubEvent) {
  if (event.type === "sessions.mcpListed") mcpStore.dispatch(event);
}

/** The lists on screen, read again after the socket reconnects; one listener serves them all. */
const mounted = new Map<string, { providerId: string; projectId: string | null; users: number }>();
let stopListening: (() => void) | undefined;

function watch(providerId: string, projectId: string | null): () => void {
  const key = listKey(providerId, projectId);
  const have = mounted.get(key) ?? { providerId, projectId, users: 0 };
  have.users += 1;
  mounted.set(key, have);
  stopListening ??= listenToHub({
    onEvent,
    onReconnect: () => {
      for (const m of mounted.values()) void loadMcp(m.providerId, m.projectId);
    },
  });
  void loadMcp(providerId, projectId);
  return () => {
    if (--have.users === 0) mounted.delete(key);
    if (mounted.size === 0) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}

/**
 * A list, live: showing it reads it (Claude Code is asked only when dev-hub has none
 * yet) and the shared socket listener keeps it current.
 */
export function useMcpList(providerId: string | undefined, projectId: string | null) {
  useEffect(() => (providerId ? watch(providerId, projectId) : undefined), [providerId, projectId]);
  const key = providerId ? listKey(providerId, projectId) : "";
  const entry = useItem(mcpStore, key);
  const load = useSyncExternalStore(
    loads.subscribe,
    () => loads.get()[key] ?? IDLE,
    () => IDLE,
  );
  return { list: entry?.list, load };
}

/** Switches a server on or off for a project; the list it answers is kept at once. */
export async function setMcpEnabled(
  providerId: string,
  projectId: string,
  server: string,
  enabled: boolean,
): Promise<void> {
  const list = await callVerb<McpList>("sessions.mcpSetEnabled", {
    providerId,
    projectId,
    server,
    enabled,
  });
  mcpStore.dispatch({ type: "sessions.mcpListed", providerId, projectId, list });
}

/** Connects a server again; the list it answers is kept at once. */
export async function reconnectMcp(
  providerId: string,
  projectId: string | null,
  server: string,
): Promise<void> {
  const list = await callVerb<McpList>("sessions.mcpReconnect", {
    providerId,
    ...(projectId ? { projectId } : {}),
    server,
  });
  mcpStore.dispatch({ type: "sessions.mcpListed", providerId, projectId, list });
}

/** Starts a sign-in; the answer holds the page to open in a browser, kept only by the caller. */
export const signInMcp = (providerId: string, projectId: string | null, server: string) =>
  callVerb<{ flowId: string; authUrl: string | null; done: boolean }>("sessions.mcpSignIn", {
    providerId,
    ...(projectId ? { projectId } : {}),
    server,
  });

export const cancelSignIn = (flowId: string) =>
  callVerb("sessions.mcpSignInCancel", { flowId }).then(() => undefined);

/** Hands a waiting sign-in the address the browser landed on (a secret: never kept or shown). */
export const submitSignInUrl = (flowId: string, url: string) =>
  callVerb("sessions.mcpSignInCallback", { flowId, url }).then(() => undefined);

export async function signOutMcp(
  providerId: string,
  projectId: string | null,
  server: string,
): Promise<void> {
  const list = await callVerb<McpList>("sessions.mcpSignOut", {
    providerId,
    ...(projectId ? { projectId } : {}),
    server,
  });
  mcpStore.dispatch({ type: "sessions.mcpListed", providerId, projectId, list });
}

/** Adds a server; `config` is its JSON, a secret that only this call carries. */
export async function addMcp(
  providerId: string,
  projectId: string | null,
  scope: "user" | "project" | "local",
  name: string,
  config: string,
): Promise<void> {
  const list = await callVerb<McpList>("sessions.mcpAdd", {
    providerId,
    ...(projectId ? { projectId } : {}),
    scope,
    name,
    config,
  });
  mcpStore.dispatch({ type: "sessions.mcpListed", providerId, projectId, list });
}

export async function removeMcp(
  providerId: string,
  projectId: string | null,
  scope: "user" | "project" | "local",
  name: string,
): Promise<void> {
  const list = await callVerb<McpList>("sessions.mcpRemove", {
    providerId,
    ...(projectId ? { projectId } : {}),
    scope,
    name,
  });
  mcpStore.dispatch({ type: "sessions.mcpListed", providerId, projectId, list });
}
