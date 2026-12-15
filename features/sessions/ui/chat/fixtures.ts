// A realistic transcript covering every chat item kind and every specialised
// tool, for the tests. Ends mid-turn: a streaming
// assistant message, a pending permission and a pending question.

import type { ChatItem } from "../../chat.ts";

let n = 0;
const at = () => new Date(Date.UTC(2026, 10, 18, 9, 0, n++ * 7)).toISOString();

const editOld = `export function formatDuration(ms: number): string {
  return \`\${ms} ms\`;
}
`;
const editNew = `export function formatDuration(ms: number): string {
  if (ms < 1000) return \`\${ms} ms\`;
  const s = ms / 1000;
  return s < 60 ? \`\${s.toFixed(1)} s\` : \`\${Math.floor(s / 60)} min\`;
}
`;

export const fixtureTranscript: ChatItem[] = [
  {
    id: "u1",
    at: at(),
    kind: "user",
    text: "The session list shows durations as raw milliseconds. Make them readable, and add a test.",
    attachments: [],
  },
  {
    id: "th1",
    at: at(),
    kind: "thinking",
    text: "The formatting lives in core/format.ts. I should read it first, then check where it is used and whether tests exist.",
  },
  {
    id: "t-todo",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_01",
    name: "TodoWrite",
    input: {
      todos: [
        { content: "Read core/format.ts", status: "completed", activeForm: "Reading" },
        { content: "Find callers of formatDuration", status: "completed", activeForm: "Finding" },
        { content: "Rewrite formatDuration", status: "in_progress", activeForm: "Rewriting" },
        { content: "Add a unit test", status: "pending", activeForm: "Adding a test" },
      ],
    },
    status: "done",
    result: "Todos updated",
    subsessionId: null,
  },
  {
    id: "t-read",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_02",
    name: "Read",
    input: { file_path: "/Users/dev/WORK/dev-hub/core/format.ts" },
    status: "done",
    result: `1\t// Formatting helpers shared by core and features.\n2\t\n3\t${editOld.trimEnd().split("\n").join("\n4\t")}`,
    subsessionId: null,
  },
  {
    id: "t-grep",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_03",
    name: "Grep",
    input: { pattern: "formatDuration", path: "features", output_mode: "files_with_matches" },
    status: "done",
    result:
      "features/sessions/ui/list.tsx\nfeatures/sessions/ui/chat/messages.tsx\nfeatures/runs/ui/RunRow.tsx",
    subsessionId: null,
  },
  {
    id: "t-glob",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_04",
    name: "Glob",
    input: { pattern: "**/*.test.ts", path: "core" },
    status: "done",
    result: "core/store.test.ts\ncore/verbs.test.ts",
    subsessionId: null,
  },
  {
    id: "a1",
    at: at(),
    kind: "assistant",
    text: "`formatDuration` only prints milliseconds. I'll switch to seconds above 1 s and minutes above 60 s:\n\n| Input | Now | After |\n| --- | --- | --- |\n| 420 | 420 ms | 420 ms |\n| 4200 | 4200 ms | 4.2 s |\n| 125000 | 125000 ms | 2 min |",
    streaming: false,
  },
  {
    id: "t-edit",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_05",
    name: "Edit",
    input: {
      file_path: "/Users/dev/WORK/dev-hub/core/format.ts",
      old_string: editOld,
      new_string: editNew,
    },
    status: "done",
    result: "The file core/format.ts has been updated.",
    subsessionId: null,
  },
  {
    id: "t-multiedit",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_06",
    name: "MultiEdit",
    input: {
      file_path: "/Users/dev/WORK/dev-hub/features/runs/ui/RunRow.tsx",
      edits: [
        {
          old_string: "import { ms } from './util';",
          new_string: "import { formatDuration } from '@dev-hub/core';",
        },
        {
          old_string: "<span>{ms(run.took)}</span>",
          new_string: "<span>{formatDuration(run.took)}</span>",
        },
      ],
    },
    status: "done",
    result: "Applied 2 edits.",
    subsessionId: null,
  },
  {
    id: "t-write",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_07",
    name: "Write",
    input: {
      file_path: "/Users/dev/WORK/dev-hub/core/format.test.ts",
      content:
        'import { expect, it } from "vite-plus/test";\nimport { formatDuration } from "./format.ts";\n\nit("formats durations", () => {\n  expect(formatDuration(420)).toBe("420 ms");\n  expect(formatDuration(4200)).toBe("4.2 s");\n});\n',
    },
    status: "done",
    result: "File created.",
    subsessionId: null,
  },
  {
    id: "t-bash",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_08",
    name: "Bash",
    input: {
      command: "pnpm exec vp test run core/format.test.ts",
      description: "Run the format tests",
    },
    status: "done",
    result:
      " ✓ core/format.test.ts (1 test) 3ms\n\n Test Files  1 passed (1)\n      Tests  1 passed (1)\n   Duration  412ms",
    subsessionId: null,
  },
  {
    id: "t-bash-err",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_09",
    name: "Bash",
    input: { command: "pnpm exec vp check" },
    status: "error",
    result:
      "features/runs/ui/RunRow.tsx:3:10 error: 'ms' is declared but never used.\nFound 1 error.",
    subsessionId: null,
  },
  {
    id: "t-task",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_10",
    name: "Task",
    input: {
      description: "Find every place that shows a duration",
      prompt:
        "Search features/ and web/ for any UI that renders a duration or elapsed time without formatDuration. Report file paths and line numbers.",
      subagent_type: "Explore",
    },
    status: "done",
    result: "Found 2 more: features/runs/ui/RunDetail.tsx:41 and web/src/StatusBar.tsx:12.",
    subsessionId: "sub-explore-1",
  },
  {
    id: "t-agent-running",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_11",
    name: "Agent",
    input: {
      description: "Review the change for edge cases",
      prompt: "Review core/format.ts for negative, NaN and very large inputs.",
      subagent_type: "general-purpose",
    },
    status: "running",
    result: null,
    subsessionId: "sub-review-2",
  },
  {
    id: "t-webfetch",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_12",
    name: "WebFetch",
    input: {
      url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/DurationFormat",
      prompt: "Is Intl.DurationFormat available in Node 24?",
    },
    status: "done",
    result: "Intl.DurationFormat is supported in Node 23+ and current browsers.",
    subsessionId: null,
  },
  {
    id: "t-websearch",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_13",
    name: "WebSearch",
    input: { query: "Intl.DurationFormat browser support 2026" },
    status: "done",
    result:
      "1. Intl.DurationFormat – MDN\n2. Can I use: Intl.DurationFormat\n3. TC39 proposal-intl-duration-format",
    subsessionId: null,
  },
  {
    id: "t-mcp",
    at: at(),
    kind: "tool",
    toolUseId: "toolu_14",
    name: "mcp__linear__get_issue",
    input: { id: "DEV-142" },
    status: "done",
    result: '{"id":"DEV-142","title":"Durations show as raw ms","state":"In Progress"}',
    subsessionId: null,
  },
  {
    id: "sys1",
    at: at(),
    kind: "system",
    text: "Conversation compacted: older messages were summarised to free context.",
  },
  {
    id: "r1",
    at: at(),
    kind: "result",
    isError: false,
    durationMs: 84_300,
    costUsd: 0.4213,
  },
  {
    id: "u2",
    at: at(),
    kind: "user",
    text: "Also fix the two places the Explore agent found.\nKeep the status bar compact.",
    attachments: [],
  },
  {
    id: "perm1",
    at: at(),
    kind: "permission",
    requestId: "req-1",
    toolName: "Edit",
    input: {
      file_path: "/Users/dev/WORK/dev-hub/web/src/StatusBar.tsx",
      old_string: "<span>{elapsed}ms</span>",
      new_string: "<span>{formatDuration(elapsed)}</span>",
    },
    status: "pending",
  },
  {
    id: "perm0",
    at: at(),
    kind: "permission",
    requestId: "req-0",
    toolName: "Bash",
    input: { command: "rm -rf node_modules/.cache", description: "Clear the build cache" },
    status: "denied",
  },
  {
    id: "q1",
    at: at(),
    kind: "question",
    requestId: "req-2",
    questions: [
      {
        question: "How should the status bar show long durations?",
        header: "Format",
        multiSelect: false,
        options: [
          { label: "Compact", description: "2m 5s" },
          { label: "Verbose", description: "2 min 5 s" },
        ],
      },
      {
        question: "Which places should also get tooltips with the exact value?",
        header: "Tooltips",
        multiSelect: true,
        options: [
          { label: "Status bar", description: "The bottom bar of the window" },
          { label: "Run detail", description: "The run's header" },
          { label: "Session list", description: "Each session row" },
        ],
      },
    ],
    status: "pending",
    answers: null,
  },
  {
    id: "a2",
    at: at(),
    kind: "assistant",
    text: "Updating `RunDetail.tsx` now. The status bar change is waiting on your permission above; meanwhile here's the plan:\n\n1. Replace the inline `ms` math with `formatDuration`\n2. Keep the",
    streaming: true,
  },
];

/** A transcript of `length` items cycling through the fixture, with unique ids. */
export function longTranscript(length: number, prefix = "x"): ChatItem[] {
  return Array.from({ length }, (_, i) => {
    const base = fixtureTranscript[i % fixtureTranscript.length]!;
    return { ...base, id: `${prefix}-${i}` } as ChatItem;
  });
}
