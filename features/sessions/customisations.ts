// What a project may set for its sessions (P8), edited in Settings' Projects
// section by core's one form. Data only; browser-safe.
//
// `summaries`: Claude Code's own summaries, which dev-hub only shows (it asks
// no model itself, P1). Findings from the spike (spikes/sdk-summaries):
//
// - `toolCalls`: a sentence per batch of tool calls, which the transcript
//   folds the calls under. Claude Code sends it only when its environment has
//   CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES=1 (not in the SDK's types; found in
//   the binary and confirmed by running), so the host sets that per launch.
//   One small model call per batch (two batches: about 700 input and 30
//   output tokens). On by default.
// - `progressSummaries`: a written progress line for each running subagent
//   (the Agent SDK's agentProgressSummaries). Each one forks the subagent's
//   conversation on the subagent's model about every 30 s, a cache read of
//   its whole context each time, for every running subagent. Off by default;
//   without it a subagent's row still says what its last tool call does,
//   which Claude Code reports for free.

import type { Customisation } from "@dev-hub/core";

export const SUMMARIES = "summaries";

/** The variable that makes Claude Code send tool_use_summary messages. */
export const TOOL_SUMMARIES_ENV = "CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES";

export const customisations: Customisation[] = [
  {
    name: SUMMARIES,
    label: "Summaries",
    description:
      "Claude Code's own summaries of what a session and its subagents are doing. Both " +
      "spend usage. They apply to sessions from their next start or resume; a session " +
      "already running keeps what it started with.",
    schema: {
      toolCalls: {
        kind: "boolean",
        label: "Tool-call summaries",
        description:
          "Claude Code writes a sentence for each batch of tool calls, and the transcript " +
          "folds the calls under it. One small model call per batch.",
      },
      progressSummaries: {
        kind: "boolean",
        label: "Subagent progress summaries",
        description:
          "Claude Code writes a line about every 30 s for each running subagent, on the " +
          "subagent's model. Without it the row shows what its last tool call does (free).",
      },
    },
    default: { toolCalls: true, progressSummaries: false },
  },
];

const field = (document: unknown, name: string): unknown =>
  typeof document === "object" && document !== null
    ? (document as Record<string, unknown>)[name]
    : undefined;

/** Whether a project's `summaries` document (as hub.customisations serves it) turns tool-call summaries on. */
export const toolCallSummariesOn = (document: unknown): boolean =>
  field(document, "toolCalls") === true;

/** Whether a project's `summaries` document turns the subagents' written progress summaries on. */
export const progressSummariesOn = (document: unknown): boolean =>
  field(document, "progressSummaries") === true;
