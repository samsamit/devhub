// Spike (LOCAL-51): when does Claude Code send its own summaries through the
// Agent SDK, and what do they cost?
//
//   node main.ts tools [--emit] [--mode default|bypassPermissions] [--user]
//       one Haiku turn with two tool batches; counts `tool_use_summary`
//       messages. --emit sets CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES=1 for the
//       `claude` child; --user loads the user's own settings as dev-hub does.
//   node main.ts agent [--summaries]
//       one Haiku turn that runs a ~75 s subagent; prints each
//       `task_progress` event. --summaries sets agentProgressSummaries.
//
// Each run prints the turn's usage per model, so a pair of runs shows what
// the summaries added. Throwaway.
//
// Findings (2026-11-26, Claude Code 2.1.331, SDK 0.3.325, Haiku):
//
// tool_use_summary
// - Never sent as dev-hub runs `claude`: 0 in every run without --emit, with
//   the user's settings loaded or not, in default and bypassPermissions.
// - Sent only when the child's environment has
//   CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES=1 (an env var the SDK types don't
//   document; read from the binary, confirmed by run). No Option gates it;
//   the permission mode and the tool mix don't matter.
// - Then: one per tool batch (the tool calls of one model response; two
//   parallel Reads gave one summary naming both ids), for the top-level
//   session only, never inside a subagent, and not for an aborted batch. It
//   arrives after the batch's results, usually once the next response has
//   begun (so after the next tool_use), the last one just before the result.
// - Cost: one extra small-model call per batch; two batches added ~700 input
//   and ~30 output tokens (about $0.00004 a summary at Haiku list price).
//
// task_progress
// - Sent without any option, once per tool call of a subagent: `description`
//   is what that call does ("Reading a.txt"), with `usage` and
//   `last_tool_name`. No model call: free.
// - With agentProgressSummaries: an extra event about every 30 s (at 31 s and
//   62 s of an 83 s subagent) whose `summary` and `description` both hold the
//   written line and which has no `last_tool_name`. Later tool-call events
//   carry no `summary`.
// - Cost: each summary is a fork of the subagent's conversation on the
//   subagent's model: a cache read of its whole context plus ~250 input and
//   ~100 output tokens. Two summaries: +8.7k cache-read, +510 input, +200
//   output tokens ($0.0021 → $0.0033 for the turn, some of it cold-cache
//   noise). It grows with the subagent's context and model: a 100k-token
//   context is a 100k cache read every 30 s for each running subagent.

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

const [kind = "", ...flags] = process.argv.slice(2);
const has = (flag: string) => flags.includes(flag);
const value = (flag: string) => (has(flag) ? flags[flags.indexOf(flag) + 1] : undefined);

const claudePath =
  process.env.DEV_HUB_CLAUDE_PATH ?? execFileSync("which", ["claude"], { encoding: "utf8" }).trim();

// The child gets a shell's environment, not an agent session's own
// CLAUDE_CODE_* variables, and no API key (D6: the user's login).
const env: Record<string, string | undefined> = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(CLAUDE_CODE_|CLAUDECODE|ANTHROPIC_)/.test(k)),
);
if (has("--emit")) env.CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES = "1";

const cwd = mkdtempSync(join(tmpdir(), "dh-spike-summaries-"));
for (const name of ["a", "b", "c"]) {
  writeFileSync(join(cwd, `${name}.txt`), `${name} holds ${name.repeat(3)}\n`);
}

const prompts: Record<string, string> = {
  tools:
    "First read a.txt and b.txt (two Read calls in one message). After their results, " +
    "run `ls` with Bash. Then answer with one short sentence.",
  agent:
    "Start one general-purpose subagent with the Agent tool in the foreground (run_in_background false) and wait for it. Its task: " +
    "run `sleep 20` with Bash, read a.txt, run `sleep 20`, read b.txt, run `sleep 20`, " +
    "read c.txt, run `sleep 15`, then report the three files' contents. " +
    "Then answer with one short sentence.",
};
const text = prompts[kind];
if (!text) throw new Error("usage: node main.ts tools|agent [flags]");

const abort = new AbortController();
async function* prompt(): AsyncGenerator<SDKUserMessage> {
  yield {
    type: "user",
    message: { role: "user", content: text },
    parent_tool_use_id: null,
    session_id: "",
  };
  await new Promise((resolve) => abort.signal.addEventListener("abort", resolve));
}

const mode = (value("--mode") ?? "bypassPermissions") as "default" | "bypassPermissions";
const started = Date.now();
const at = () => `${((Date.now() - started) / 1000).toFixed(1).padStart(5)}s`;

const q = query({
  prompt: prompt(),
  options: {
    pathToClaudeCodeExecutable: claudePath,
    env,
    cwd,
    abortController: abort,
    persistSession: false,
    settingSources: has("--user") ? ["user"] : [],
    strictMcpConfig: true,
    mcpServers: {},
    tools: kind === "agent" ? ["Read", "Bash", "Agent"] : ["Read", "Bash"],
    model: "haiku",
    includePartialMessages: true,
    forwardSubagentText: true,
    permissionMode: mode,
    allowDangerouslySkipPermissions: true,
    canUseTool: async (_name, input) => ({ behavior: "allow", updatedInput: input }),
    ...(has("--summaries") ? { agentProgressSummaries: true } : {}),
  },
});

console.log(
  "run         ",
  kind,
  flags.join(" "),
  "| claude",
  execFileSync(claudePath, ["--version"], { encoding: "utf8" }).trim(),
);
const counts = { toolSummaries: 0, progress: 0, progressWithSummary: 0 };
for await (const msg of q) {
  const sub = "parent_tool_use_id" in msg && msg.parent_tool_use_id ? "  sub " : "";
  if (msg.type === "assistant") {
    for (const block of msg.message.content) {
      if (block.type === "tool_use") console.log(at(), `${sub}tool_use`, block.name, block.id);
    }
  } else if (msg.type === "user" && Array.isArray(msg.message.content)) {
    for (const block of msg.message.content) {
      if (block.type === "tool_result") console.log(at(), `${sub}tool_result`, block.tool_use_id);
    }
  } else if (msg.type === "tool_use_summary") {
    counts.toolSummaries++;
    console.log(at(), "TOOL_USE_SUMMARY", JSON.stringify(msg));
  } else if (msg.type === "system" && msg.subtype === "task_progress") {
    counts.progress++;
    if (msg.summary) counts.progressWithSummary++;
    console.log(at(), "TASK_PROGRESS", JSON.stringify({ ...msg, uuid: undefined }));
  } else if (msg.type === "system" && msg.subtype.startsWith("task_")) {
    console.log(at(), msg.subtype, JSON.stringify({ ...msg, uuid: undefined }).slice(0, 300));
  } else if (msg.type === "result") {
    console.log(at(), "result", msg.subtype, "cost", msg.total_cost_usd, "turns", msg.num_turns);
    for (const [model, usage] of Object.entries(msg.modelUsage ?? {})) {
      console.log("  usage", model, JSON.stringify(usage));
    }
    break;
  }
}
console.log("counts      ", counts);
abort.abort();
process.exit(0);
