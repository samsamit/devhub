// Turns the Agent SDK's message stream into chat items (chat.ts). Pure apart
// from the state it keeps per live session: it returns effects and the host
// applies them (store, emit). One mapper per running query.
//
// - Partial stream events create the assistant/thinking item and grow it with
//   deltas; the complete assistant message that follows replaces it with the
//   final text (streaming: false).
// - An Agent (formerly Task) tool call opens a subsession; every message with
//   that call's id as parent_tool_use_id goes into the subsession's transcript.
//   A foreground subagent ends with its tool result; a background one with its
//   task_notification.
// - Claude Code's own summaries (it writes them; dev-hub never asks a model):
//   a tool_use_summary becomes a summary item naming the tool calls it covers,
//   and a subagent's task_progress becomes its subsession's progress.
// - A subagent's messages carry its agent id (agent_id), which stays the same
//   when Claude Code resumes it (SendMessage), even in a later query whose
//   parent_tool_use_id is new: messages go by agent id first, then by
//   parent_tool_use_id. `knownAgent` finds subsessions recorded earlier.

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ChatItem, SessionStatus, SubagentProgress } from "./chat.ts";

type Status = typeof SessionStatus._zod.output;
type ToolItem = Extract<ChatItem, { kind: "tool" }>;
type StreamedItem = Extract<ChatItem, { kind: "assistant" | "thinking" }>;

export type Subsession = {
  id: string;
  parentId: string;
  title: string;
  agentType: string | null;
};

export type Effect =
  /** A subagent started: create its subsession before items arrive for it. */
  | { type: "subsession"; session: Subsession }
  /** Insert or replace an item (same id = same item). */
  | { type: "item"; sessionId: string; item: ChatItem }
  /** Text appended to a streaming item; `item` is the item with it applied. */
  | { type: "delta"; sessionId: string; item: StreamedItem; text: string }
  | { type: "status"; sessionId: string; status: Status }
  /** What a running subagent is doing now (chat.ts SubagentProgress); null: a new run, nothing reported yet. */
  | { type: "progress"; sessionId: string; progress: SubagentProgress | null }
  /** Claude Code's agent id for a subsession, once known. */
  | { type: "agentId"; sessionId: string; agentId: string }
  | { type: "claudeSessionId"; id: string };

/** Tool names that start a subagent. `Task` is the name older CLIs used. */
export const AGENT_TOOLS = new Set(["Agent", "Task"]);

export const RESULT_LIMIT = 4000;

export function truncate(text: string, limit = RESULT_LIMIT): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n… (${text.length - limit} more characters)`;
}

type Block = { type: string; [key: string]: unknown };

function blocks(content: unknown): Block[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? (content as Block[]) : [];
}

function resultText(content: unknown): string {
  return blocks(content)
    .map((b) => (b.type === "text" ? str(b.text) : `[${b.type}]`))
    .join("\n");
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** Why a turn ended on an error result that carries no message of its own. */
const FAILED_TURN: Record<string, string> = {
  error_max_turns: "The turn stopped at its turn limit.",
  error_max_budget_usd: "The turn stopped at its budget limit.",
  error_max_structured_output_retries: "The turn couldn't produce its structured output.",
  error_during_execution: "The turn failed while it ran.",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function createMapper(options: {
  /** dev-hub's id for the top-level session this query runs. */
  rootId: string;
  newId: () => string;
  now?: () => string;
  /** A subsession recorded earlier (e.g. by an earlier query) for a subagent's agent id. */
  knownAgent?: (agentId: string) => string | undefined;
}) {
  const { rootId, newId } = options;
  const now = options.now ?? (() => new Date().toISOString());

  /** Agent tool_use id → subsession id. */
  const subsessionByToolUse = new Map<string, string>();
  /** Subagent (task) id → subsession id. */
  const subsessionByAgent = new Map<string, string>();
  const backgrounded = new Set<string>();
  /** Background subagents whose task has ended. */
  const finishedSubs = new Set<string>();
  /** Subsessions stopped on their own (stopTask): their failed tool result means stopped. */
  const stoppedSubs = new Set<string>();
  /** A subagent's prompt, shown from its Agent call: the copy its run echoes is skipped. */
  const prompts = new Map<string, string>();
  const tools = new Map<string, { sessionId: string; item: ToolItem }>();
  /** Current streamed message per session: its id and items by block index. */
  const streams = new Map<string, { messageId: string; items: Map<number, StreamedItem> }>();
  /** Streamed items waiting for their complete assistant message, by message id. */
  const unfinished = new Map<string, StreamedItem[]>();
  /** Streamed items already announced; empty thinking blocks are never shown. */
  const shown = new Set<string>();
  /** Each subsession's last progress: a report renews one line and keeps the other. */
  const progressOf = new Map<string, SubagentProgress>();

  /** The subsession of a subagent by its agent id: from this query, or recorded earlier. */
  function agentSubsession(agentId: string | undefined): string | undefined {
    if (!agentId) return undefined;
    let id = subsessionByAgent.get(agentId);
    if (!id) {
      id = options.knownAgent?.(agentId);
      if (id) subsessionByAgent.set(agentId, id);
    }
    return id;
  }

  /** Records a subsession's agent id; an effect the first time. */
  function learnAgent(agentId: unknown, sessionId: string): Effect[] {
    if (typeof agentId !== "string" || !agentId || subsessionByAgent.get(agentId) === sessionId) {
      return [];
    }
    subsessionByAgent.set(agentId, sessionId);
    return [{ type: "agentId", sessionId, agentId }];
  }

  /**
   * Where a message goes: by agent id first, then by parent_tool_use_id; the
   * root for neither. A resumed subagent's parent_tool_use_id can be new to
   * this query: it is bound to the agent's subsession, so stream events (which
   * carry no agent id) follow. Undefined for an unknown parent_tool_use_id.
   */
  function route(parentToolUseId: string | null | undefined, agentId?: string) {
    const byAgent = agentSubsession(agentId);
    if (byAgent) {
      if (parentToolUseId && !subsessionByToolUse.has(parentToolUseId)) {
        subsessionByToolUse.set(parentToolUseId, byAgent);
      }
      return byAgent;
    }
    return parentToolUseId ? subsessionByToolUse.get(parentToolUseId) : rootId;
  }

  const target = (parentToolUseId: string | null | undefined, agentId?: string): string =>
    route(parentToolUseId, agentId) ?? rootId;

  function streamEvent(msg: Extract<SDKMessage, { type: "stream_event" }>): Effect[] {
    // A subagent's stream before its first complete message names it is
    // dropped: that message follows, routed by its agent id.
    const sessionId = route(msg.parent_tool_use_id);
    if (sessionId === undefined) return [];
    const event = msg.event;
    const effects: Effect[] = [];
    if (event.type === "message_start") {
      // Once per message, not per token: each status effect reads the session.
      if (sessionId === rootId) effects.push({ type: "status", sessionId, status: "running" });
      streams.set(sessionId, { messageId: event.message.id, items: new Map() });
    } else if (event.type === "content_block_stop") {
      // The block is complete: store its text once (deltas only travel as events).
      const item = streams.get(sessionId)?.items.get(event.index);
      if (item && shown.has(item.id)) effects.push({ type: "item", sessionId, item: { ...item } });
    } else if (event.type === "content_block_start") {
      const stream = streams.get(sessionId);
      const block = event.content_block;
      if (!stream || (block.type !== "text" && block.type !== "thinking")) return effects;
      const base = { id: `${stream.messageId}:${event.index}`, at: now() };
      const item: StreamedItem =
        block.type === "text"
          ? { ...base, kind: "assistant", text: block.text ?? "", streaming: true }
          : { ...base, kind: "thinking", text: block.thinking ?? "" };
      stream.items.set(event.index, item);
      const list = unfinished.get(stream.messageId) ?? [];
      list.push(item);
      unfinished.set(stream.messageId, list);
      if (item.kind === "assistant" || item.text) {
        shown.add(item.id);
        effects.push({ type: "item", sessionId, item });
      }
    } else if (event.type === "content_block_delta") {
      const item = streams.get(sessionId)?.items.get(event.index);
      const delta = event.delta;
      const text =
        delta.type === "text_delta"
          ? delta.text
          : delta.type === "thinking_delta"
            ? delta.thinking
            : "";
      if (!item || !text) return effects;
      item.text += text;
      if (shown.has(item.id)) {
        effects.push({ type: "delta", sessionId, item: { ...item }, text });
      } else {
        shown.add(item.id);
        effects.push({ type: "item", sessionId, item: { ...item } });
      }
    }
    return effects;
  }

  /** The streamed item a complete block finishes, if it was streamed. */
  function claimStreamed(messageId: string, kind: StreamedItem["kind"]): StreamedItem | undefined {
    const list = unfinished.get(messageId);
    const index = list?.findIndex((i) => i.kind === kind) ?? -1;
    if (!list || index < 0) return undefined;
    const [item] = list.splice(index, 1);
    if (list.length === 0) unfinished.delete(messageId);
    return item;
  }

  function assistant(msg: Extract<SDKMessage, { type: "assistant" }>): Effect[] {
    const sessionId = target(msg.parent_tool_use_id, msg.agent_id);
    const effects: Effect[] = [];
    if (sessionId === rootId) effects.push({ type: "status", sessionId, status: "running" });
    if (sessionId !== rootId) effects.push(...learnAgent(msg.agent_id, sessionId));

    const message = msg.message;
    for (const [index, block] of (message.content as unknown as Block[]).entries()) {
      if (block.type === "text" || block.type === "thinking") {
        const kind = block.type === "text" ? "assistant" : "thinking";
        const text = str(block.type === "text" ? block.text : block.thinking);
        const streamed = claimStreamed(message.id, kind);
        const wasShown = streamed ? shown.delete(streamed.id) : false;
        if (kind === "thinking" && !text && !wasShown) continue;
        const base = { id: streamed?.id ?? `${msg.uuid}:${index}`, at: streamed?.at ?? now() };
        const item: ChatItem =
          kind === "assistant"
            ? { ...base, kind, text, streaming: false }
            : { ...base, kind, text };
        effects.push({ type: "item", sessionId, item });
      } else if (block.type === "tool_use" || block.type === "server_tool_use") {
        const toolUseId = str(block.id);
        const name = str(block.name);
        const input = isRecord(block.input) ? block.input : {};
        let subsessionId: string | null = null;
        if (AGENT_TOOLS.has(name)) {
          subsessionId = newId();
          subsessionByToolUse.set(toolUseId, subsessionId);
          const description = typeof input.description === "string" ? input.description : "";
          effects.push({
            type: "subsession",
            session: {
              id: subsessionId,
              parentId: sessionId,
              title: description || "Subagent",
              agentType: typeof input.subagent_type === "string" ? input.subagent_type : null,
            },
          });
          // A background subagent's run doesn't echo its prompt, so it shows from here.
          const prompt = str(input.prompt).trim();
          if (prompt) {
            prompts.set(subsessionId, prompt);
            effects.push({
              type: "item",
              sessionId: subsessionId,
              item: {
                id: `prompt:${toolUseId}`,
                at: now(),
                kind: "user",
                text: prompt,
                attachments: [],
              },
            });
          }
        }
        const item: ToolItem = {
          id: `tool:${toolUseId}`,
          at: now(),
          kind: "tool",
          toolUseId,
          name,
          input,
          status: "running",
          result: null,
          subsessionId,
        };
        tools.set(toolUseId, { sessionId, item });
        effects.push({ type: "item", sessionId, item });
      }
    }
    if (msg.error) {
      effects.push({
        type: "item",
        sessionId,
        item: { id: `${msg.uuid}:error`, at: now(), kind: "system", text: `Error: ${msg.error}` },
      });
    }
    return effects;
  }

  function user(msg: Extract<SDKMessage, { type: "user" }>): Effect[] {
    const agentId = "agent_id" in msg ? msg.agent_id : undefined;
    const sessionId = target(msg.parent_tool_use_id, agentId);
    const effects: Effect[] = [];
    const texts: string[] = [];
    for (const block of blocks(msg.message.content)) {
      if (block.type === "text") texts.push(str(block.text));
      if (block.type !== "tool_result") continue;
      const toolUseId = str(block.tool_use_id);
      const tool = tools.get(toolUseId);
      if (!tool) continue;
      const subsessionId = subsessionByToolUse.get(toolUseId);
      // A foreground subagent stopped on its own ends its call as interrupted: not a failure.
      const ended = subsessionId !== undefined && stoppedSubs.delete(subsessionId);
      const stopped = ended && block.is_error === true && !backgrounded.has(subsessionId);
      const failed = block.is_error === true && !stopped;
      const launched =
        isRecord(msg.tool_use_result) && msg.tool_use_result.status === "async_launched";
      // A background subagent's call returns at once; it runs on until its task ends.
      const runsOn =
        !failed && subsessionId !== undefined && launched && !finishedSubs.has(subsessionId);
      tool.item = {
        ...tool.item,
        status: runsOn ? "running" : failed ? "error" : "done",
        result: stopped ? "Stopped." : truncate(resultText(block.content)),
      };
      effects.push({ type: "item", sessionId: tool.sessionId, item: tool.item });

      if (subsessionId && isRecord(msg.tool_use_result)) {
        effects.push(...learnAgent(msg.tool_use_result.agentId, subsessionId));
      }
      if (subsessionId && launched) backgrounded.add(subsessionId);
      if (subsessionId && !backgrounded.has(subsessionId)) {
        effects.push({
          type: "status",
          sessionId: subsessionId,
          status: stopped ? "stopped" : failed ? "error" : "idle",
        });
      }
    }
    // Text the user typed into a top-level session is recorded by the host
    // when it is sent; text inside a subagent is its prompt, shown here.
    const text = texts.join("\n").trim();
    if (text && prompts.get(sessionId) === text) {
      prompts.delete(sessionId);
    } else if (text && sessionId !== rootId && !msg.isSynthetic) {
      effects.push({
        type: "item",
        sessionId,
        item: { id: msg.uuid ?? newId(), at: now(), kind: "user", text, attachments: [] },
      });
    }
    return effects;
  }

  function subsessionOf(taskId: string, toolUseId: string | undefined): string | undefined {
    const byTool = toolUseId ? subsessionByToolUse.get(toolUseId) : undefined;
    return byTool ?? agentSubsession(taskId);
  }

  function map(msg: SDKMessage): Effect[] {
    switch (msg.type) {
      case "stream_event":
        return streamEvent(msg);
      case "assistant":
        return assistant(msg);
      case "user":
        return user(msg);
      case "result":
        return [
          // An interrupted turn ends without the complete message: its text is final as streamed.
          ...finishStreams(rootId),
          {
            type: "item",
            sessionId: rootId,
            item: {
              id: msg.uuid,
              at: now(),
              kind: "result",
              isError: msg.is_error || msg.subtype !== "success",
              durationMs: msg.duration_ms,
              costUsd: msg.total_cost_usd ?? null,
            },
          },
          // A turn Claude Code ended on an error says why, so a failed session names its cause.
          ...(msg.subtype === "success"
            ? []
            : [
                {
                  type: "item" as const,
                  sessionId: rootId,
                  item: {
                    id: `${msg.uuid}:failure`,
                    at: now(),
                    kind: "system" as const,
                    text: truncate(
                      (msg.errors ?? []).join("\n").trim() || FAILED_TURN[msg.subtype],
                    ),
                  },
                },
              ]),
          { type: "status", sessionId: rootId, status: "idle" },
        ];
      case "tool_use_summary": {
        // Claude Code's sentence for one batch of tool calls. The calls may be
        // an earlier query's (a resumed session), which this mapper never saw:
        // the item only names them, and they are the root's (Claude Code
        // summarises no subagent's calls).
        const text = msg.summary.trim();
        const toolUseIds = msg.preceding_tool_use_ids;
        const first = toolUseIds[0];
        if (!text || first === undefined) return [];
        return [
          {
            type: "item",
            sessionId: tools.get(first)?.sessionId ?? rootId,
            item: { id: `summary:${msg.uuid}`, at: now(), kind: "summary", text, toolUseIds },
          },
        ];
      }
      case "system":
        switch (msg.subtype) {
          case "init":
            return [
              { type: "claudeSessionId", id: msg.session_id },
              { type: "status", sessionId: rootId, status: "running" },
            ];
          case "compact_boundary":
            return [
              {
                type: "item",
                sessionId: rootId,
                item: { id: msg.uuid, at: now(), kind: "system", text: "Conversation compacted." },
              },
            ];
          case "task_started": {
            const started = msg.tool_use_id && subsessionByToolUse.get(msg.tool_use_id);
            if (started) {
              if (msg.is_backgrounded) backgrounded.add(started);
              return learnAgent(msg.task_id, started);
            }
            // A subagent resumed (SendMessage): same agent id, another tool call.
            const resumed = agentSubsession(msg.task_id);
            if (!resumed) return [];
            backgrounded.add(resumed);
            // A new run: what the last one reported is the past.
            progressOf.delete(resumed);
            return [
              { type: "progress", sessionId: resumed, progress: null },
              { type: "status", sessionId: resumed, status: "running" },
            ];
          }
          case "task_updated": {
            const id = subsessionOf(msg.task_id, undefined);
            if (id && msg.patch.is_backgrounded) backgrounded.add(id);
            return [];
          }
          case "task_progress": {
            // Only subagents: a subagent's shell command is a task too, but no subsession.
            const id = subsessionOf(msg.task_id, msg.tool_use_id);
            if (!id) return [];
            const last = progressOf.get(id);
            // One report per tool call says what the call does. With progress
            // summaries on, a report about every 30 s carries the written line
            // instead (as `summary` and `description` both) and names no tool.
            const written = msg.summary?.trim() || null;
            const progress: SubagentProgress = {
              summary: written ?? last?.summary ?? null,
              activity: written ? (last?.activity ?? null) : msg.description.trim() || null,
              lastToolName: msg.last_tool_name ?? last?.lastToolName ?? null,
              totalTokens: msg.usage.total_tokens,
              toolUses: msg.usage.tool_uses,
              durationMs: msg.usage.duration_ms,
              latest: written ? "summary" : "activity",
            };
            progressOf.set(id, progress);
            return [{ type: "progress", sessionId: id, progress }];
          }
          case "task_notification": {
            const id = subsessionOf(msg.task_id, msg.tool_use_id);
            if (!id) return [];
            const status: Status =
              msg.status === "completed" ? "idle" : msg.status === "failed" ? "error" : "stopped";
            // Its blocked Agent call may still end, as interrupted; once ended it never will.
            // The notification may name no tool call: the call that opened the subsession then.
            const toolUseId =
              msg.tool_use_id ??
              [...subsessionByToolUse].find(([, sub]) => sub === id)?.[0] ??
              undefined;
            const call = toolUseId ? tools.get(toolUseId) : undefined;
            if (status === "stopped" && !backgrounded.has(id) && call?.item.status === "running") {
              stoppedSubs.add(id);
            }
            const effects: Effect[] = [];
            // Kept even before its call returns: a call that then returns launched is done.
            finishedSubs.add(id);
            if (backgrounded.has(id)) {
              // A background subagent's call, running on since it returned, ends with it.
              if (call?.item.status === "running" && call.item.result !== null) {
                call.item = {
                  ...call.item,
                  status: status === "error" ? "error" : "done",
                  ...(status === "stopped" ? { result: "Stopped." } : {}),
                };
                effects.push({ type: "item", sessionId: call.sessionId, item: call.item });
              }
            }
            effects.push({ type: "status", sessionId: id, status });
            return effects;
          }
          default:
            return [];
        }
      default:
        return [];
    }
  }

  /** Items of a session still streaming become final as they stand. */
  function finishStreams(sessionId: string): Effect[] {
    const effects: Effect[] = [];
    for (const item of streams.get(sessionId)?.items.values() ?? []) {
      if (!shown.delete(item.id)) continue;
      const final: ChatItem =
        item.kind === "assistant" ? { ...item, streaming: false } : { ...item };
      effects.push({ type: "item", sessionId, item: final });
    }
    return effects;
  }

  /**
   * The query ended (stopped or crashed): nothing more will arrive, so text
   * still streaming is final as it stands and tools still running failed.
   */
  function finish(reason: string): Effect[] {
    const effects: Effect[] = [...streams.keys()].flatMap(finishStreams);
    for (const tool of tools.values()) {
      if (tool.item.status !== "running") continue;
      tool.item = { ...tool.item, status: "error", result: reason };
      effects.push({ type: "item", sessionId: tool.sessionId, item: tool.item });
    }
    streams.clear();
    unfinished.clear();
    return effects;
  }

  return {
    map,
    finish,
    /** The subsession a subagent (by its agent/task id) writes to, if known. */
    subsessionForAgent: agentSubsession,
    /**
     * The host is stopping this subsession on its own (`yes`, or false when
     * that failed): its foreground call's end then means stopped.
     */
    stopped: (subsessionId: string, yes = true) => {
      if (yes && !backgrounded.has(subsessionId)) stoppedSubs.add(subsessionId);
      else stoppedSubs.delete(subsessionId);
    },
  };
}

export type Mapper = ReturnType<typeof createMapper>;
