// PostToolBatch: after a batch of edits, format, lint and type-check the
// changed files, and run the design detector on changed UI files. Feedback
// only: it never blocks. The Stop gate is what blocks.

import { existsSync } from "node:fs";
import { codeFiles, IMPECCABLE, readInput, run, tail, uiFiles } from "./lib.ts";

type Call = { tool_name?: string; tool_input?: { file_path?: string; notebook_path?: string } };
const input = readInput();
const calls = (input.tool_calls as Call[] | undefined) ?? [];
const edited = calls
  .filter((c) => /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(c.tool_name ?? ""))
  .map((c) => c.tool_input?.file_path ?? c.tool_input?.notebook_path ?? "")
  .filter(Boolean);

const files = codeFiles(edited);
if (files.length === 0) process.exit(0);

const notes: string[] = [];
const check = run("pnpm", ["exec", "vp", "check", "--fix", ...files]);
if (!check.ok)
  notes.push(`vp check found problems in the files you just edited:\n${tail(check.output, 40)}`);

const ui = uiFiles(files);
if (ui.length > 0 && existsSync(IMPECCABLE)) {
  const detect = run(IMPECCABLE, ["detect", "--quiet", "--no-advisory", ...ui]);
  if (!detect.ok)
    notes.push(
      `The design detector flagged UI issues (see the impeccable skill):\n${tail(detect.output, 30)}`,
    );
}

if (notes.length > 0) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "PostToolBatch", additionalContext: notes.join("\n\n") },
    }),
  );
}
process.exit(0);
