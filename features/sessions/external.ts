// Sessions started outside dev-hub (D4, D17): Claude Code sessions in a
// project's folder that dev-hub didn't start (the terminal, the desktop app,
// another tool). They are read only through the Agent SDK's session functions,
// never by parsing ~/.claude files: the transcript format is internal, so this
// one small reader is all that touches it. dev-hub keeps no copy of them.
//
// "Continue here" forks: the SDK copies the transcript into a new Claude Code
// session, which becomes an ordinary dev-hub session (resumed on its first
// message), so two processes never write one transcript.

import { randomUUID } from "node:crypto";
import type {
  forkSession,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  SDKMessage,
  SDKSessionInfo,
  SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { VerbFailure, type VerbContext } from "@dev-hub/core";
import type { ChatItem, ExternalSession, SessionSummary } from "./chat.ts";
import { titleOf, type HostOf } from "./host.ts";
import { createMapper, truncate } from "./mapping.ts";

/** The Agent SDK's session-file functions, narrowed so tests can pass fakes. */
export type SessionFiles = {
  listSessions: typeof listSessions;
  getSessionInfo: typeof getSessionInfo;
  getSessionMessages: typeof getSessionMessages;
  forkSession: typeof forkSession;
};

/** Listing reads every session file's head; a sidebar expand and its view share one read. */
const LIST_TTL_MS = 5000;
/** The most messages read into a transcript view, from the end. */
export const MESSAGE_LIMIT = 800;
/** The most chat items a transcript view shows, from the end. */
export const ITEM_LIMIT = 400;

const COMPACT_PREFIX = "This session is being continued from a previous conversation";

/** An SDK session's summary as dev-hub shows it. */
export function toExternal(info: SDKSessionInfo, projectId: string): ExternalSession {
  const title = info.customTitle || info.summary || info.firstPrompt || "Untitled session";
  return {
    claudeSessionId: info.sessionId,
    projectId,
    title: titleOf(title),
    updatedAt: new Date(info.lastModified).toISOString(),
    gitBranch: info.gitBranch || null,
  };
}

/**
 * What a user entry in Claude Code's transcript shows: the prompt, a /command
 * as typed, a command's output or a notice; null for Claude Code's own
 * bookkeeping (caveats, reminders).
 */
export function userEntry(raw: string): { kind: "user" | "system"; text: string } | null {
  const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  if (!text || text.startsWith("Caveat:") || text.startsWith("<local-command-caveat>")) return null;
  const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(text);
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim();
    const name = command[1]!.trim();
    return { kind: "user", text: args ? `${name} ${args}` : name };
  }
  const output =
    /<local-command-(?:stdout|stderr)>([\s\S]*?)<\/local-command-(?:stdout|stderr)>/.exec(text);
  if (output) {
    const shown = output[1]!.trim();
    return shown ? { kind: "system", text: truncate(shown, 1000) } : null;
  }
  if (text.startsWith("[Request interrupted by user"))
    return { kind: "system", text: "Interrupted." };
  if (text.startsWith(COMPACT_PREFIX)) {
    return { kind: "system", text: "Conversation compacted: earlier messages were summarized." };
  }
  return { kind: "user", text };
}

type Block = { type: string; text?: unknown };

/**
 * A session's messages as chat items: the user's prompts, Claude's text and
 * thinking, tool calls with their results (the live mapping, mapping.ts).
 * Subagents show as their Agent tool call; their own transcripts aren't read.
 * Each item's time is its entry's `timestamp` (present though the SDK's type
 * leaves it out), else `fallback`.
 */
export function mapMessages(messages: readonly SessionMessage[], fallback: string): ChatItem[] {
  const rootId = "external";
  let at = fallback;
  const mapper = createMapper({ rootId, newId: randomUUID, now: () => at });
  const items = new Map<string, ChatItem>();
  const put = (item: ChatItem) => {
    // A subagent call opens no subsession here: there is none to open.
    items.set(item.id, item.kind === "tool" ? { ...item, subsessionId: null } : item);
  };
  for (const message of messages) {
    if (message.parent_tool_use_id !== null) continue; // A subagent's own message.
    const stamp = (message as { timestamp?: unknown }).timestamp;
    at = typeof stamp === "string" && !Number.isNaN(Date.parse(stamp)) ? stamp : fallback;
    if (message.type === "user") {
      const content = (message.message as { content?: unknown } | null)?.content;
      const blocks: Block[] =
        typeof content === "string"
          ? [{ type: "text", text: content }]
          : Array.isArray(content)
            ? (content as Block[])
            : [];
      const text = blocks
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text as string)
        .join("\n");
      const entry = userEntry(text);
      if (entry?.kind === "user") {
        put({ id: message.uuid, at, kind: "user", text: entry.text, attachments: [] });
      } else if (entry) {
        put({ id: message.uuid, at, kind: "system", text: entry.text });
      }
    }
    if (message.type !== "user" && message.type !== "assistant") continue;
    const sdkMessage = {
      type: message.type,
      message: message.message,
      parent_tool_use_id: null,
      uuid: message.uuid,
      session_id: message.session_id,
    } as unknown as SDKMessage;
    for (const effect of mapper.map(sdkMessage)) {
      if (effect.type === "item" && effect.sessionId === rootId) put(effect.item);
    }
  }
  return [...items.values()];
}

/** The last `limit` items, with a notice in front when earlier ones were left out. */
function bounded(items: ChatItem[], cut: boolean, claudeSessionId: string, at: string) {
  const truncated = cut || items.length > ITEM_LIMIT;
  const shown = items.slice(-ITEM_LIMIT);
  if (truncated) {
    shown.unshift({
      id: "external:truncated",
      at,
      kind: "system",
      text:
        `Showing the latest ${shown.length} items; earlier ones are in Claude Code's ` +
        `transcript (\`claude --resume ${claudeSessionId}\`).`,
    });
  }
  return { items: shown, truncated };
}

/** The host finds project folders and records the adopted copy, with its own options. */
export function createExternal(files: SessionFiles, hostOf: HostOf) {
  const cache = new Map<string, { at: number; list: Promise<SDKSessionInfo[]> }>();

  const projectPath = (ctx: VerbContext, projectId: string) => hostOf(ctx).projectPath(projectId);

  /** Claude Code session ids dev-hub runs (its sessions, forked subagents, adopted forks). */
  function ownIds(ctx: VerbContext): Set<string> {
    // Also the originals of adopted forks: continued in dev-hub, so not "outside" any more.
    const rows = ctx.db
      .prepare(
        `SELECT claude_session_id AS id FROM sessions_sessions WHERE claude_session_id IS NOT NULL
         UNION SELECT forked_from FROM sessions_sessions WHERE forked_from IS NOT NULL`,
      )
      .all() as { id: string }[];
    return new Set(rows.map((r) => r.id));
  }

  /** Every session in the folder itself (not its worktrees), newest first; cached briefly. */
  function listDir(dir: string, refresh: boolean): Promise<SDKSessionInfo[]> {
    const hit = cache.get(dir);
    if (hit && !refresh && Date.now() - hit.at < LIST_TTL_MS) return hit.list;
    const list = files
      .listSessions({ dir, includeWorktrees: false })
      .then((sessions) => [...sessions].sort((a, b) => b.lastModified - a.lastModified));
    cache.set(dir, { at: Date.now(), list });
    list.catch(() => cache.delete(dir));
    return list;
  }

  /** An outside session of the project, or a failure the caller can act on. */
  async function find(ctx: VerbContext, projectId: string, claudeSessionId: string) {
    const dir = await projectPath(ctx, projectId);
    if (ownIds(ctx).has(claudeSessionId)) {
      throw new VerbFailure(
        `Claude Code session "${claudeSessionId}" is one dev-hub runs or already continued; ` +
          "open it from sessions.list",
      );
    }
    const info = await files.getSessionInfo(claudeSessionId, { dir });
    if (!info) {
      throw new VerbFailure(
        `there is no Claude Code session "${claudeSessionId}" in the project's folder`,
      );
    }
    return { dir, session: toExternal(info, projectId) };
  }

  /** The session's messages as bounded chat items. */
  async function itemsOf(id: string, dir: string, at: string) {
    const messages = await files.getSessionMessages(id, { dir });
    const cut = messages.length > MESSAGE_LIMIT;
    return { all: mapMessages(messages.slice(-MESSAGE_LIMIT), at), cut };
  }

  return {
    async list(
      ctx: VerbContext,
      projectId: string,
      limit: number,
      refresh = false,
    ): Promise<ExternalSession[]> {
      const dir = await projectPath(ctx, projectId);
      const own = ownIds(ctx);
      const sessions = await listDir(dir, refresh);
      return sessions
        .filter((s) => !own.has(s.sessionId))
        .slice(0, limit)
        .map((s) => toExternal(s, projectId));
    },

    async transcript(ctx: VerbContext, projectId: string, claudeSessionId: string) {
      const { dir, session } = await find(ctx, projectId, claudeSessionId);
      const { all, cut } = await itemsOf(claudeSessionId, dir, session.updatedAt);
      return { session, ...bounded(all, cut, claudeSessionId, session.updatedAt) };
    },

    /**
     * Continues an outside session in dev-hub as a fork: Claude Code copies its
     * transcript into a new session, which dev-hub records (idle; its first
     * message resumes it) with the original's history and a notice.
     */
    async adopt(
      ctx: VerbContext,
      projectId: string,
      claudeSessionId: string,
    ): Promise<SessionSummary> {
      const { dir, session: original } = await find(ctx, projectId, claudeSessionId);
      const { sessionId: forkId } = await files.forkSession(claudeSessionId, { dir });
      const at = new Date().toISOString();
      const { all, cut } = await itemsOf(forkId, dir, original.updatedAt);
      const { items } = bounded(all, cut, claudeSessionId, original.updatedAt);
      // Nothing runs the copy yet: a tool call without its result never got one.
      const history = items.map((item): ChatItem =>
        item.kind === "tool" && item.status === "running"
          ? { ...item, status: "error", result: "No result in the transcript." }
          : item,
      );
      history.push({
        id: `adopted:${forkId}`,
        at,
        kind: "system",
        text:
          "Continued here from a Claude Code session started outside dev-hub. This is a copy " +
          `(a fork): the original stays as it was, and \`claude --resume ${claudeSessionId}\` ` +
          "still opens it in the terminal. Messages you send here go to the copy only.",
      });
      const saved = hostOf(ctx).adopt({
        claudeSessionId: forkId,
        forkedFrom: claudeSessionId,
        projectId,
        title: original.title,
        history,
      });
      cache.delete(dir);
      return saved;
    },
  };
}

export type External = ReturnType<typeof createExternal>;
