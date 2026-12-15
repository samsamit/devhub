// Stop / SubagentStop: an agent can't finish while the checks are red.
// Runs `vp check` (format, lint incl. dev-hub rules, type-check) and the test
// suite. Skips when nothing changed since the last green run. Exit 2 sends
// the failures back to the agent to fix.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { codeFiles, readInput, ROOT, run, tail } from "./lib.ts";

const input = readInput();
const stateDir = join(ROOT, ".claude", ".gate");
mkdirSync(stateDir, { recursive: true });

// What changed: tracked edits against HEAD plus untracked files.
const status = run("git", ["status", "--porcelain=v1", "-uall"]).output;
const changed = codeFiles(
  status
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^.* -> /, "")),
);
if (changed.length === 0) process.exit(0);

const hash = createHash("sha256");
for (const f of changed.sort()) hash.update(f).update(readFileSync(join(ROOT, f)));
const fingerprint = hash.digest("hex");
const lastGreen = (() => {
  try {
    return readFileSync(join(stateDir, "last-green"), "utf8");
  } catch {
    return "";
  }
})();
if (fingerprint === lastGreen) process.exit(0);

const failures: string[] = [];
const check = run("pnpm", ["exec", "vp", "check"]);
if (!check.ok)
  failures.push(
    `vp check failed (fix with \`pnpm exec vp check --fix\` where it can):\n${tail(check.output)}`,
  );
const tests = run("pnpm", ["exec", "vp", "test", "run"]);
if (!tests.ok) failures.push(`Tests failed:\n${tail(tests.output)}`);

const report = {
  at: new Date().toISOString(),
  event: input.hook_event_name ?? "Stop",
  changed,
  ok: failures.length === 0,
};
if (failures.length === 0) {
  writeFileSync(join(stateDir, "last-green"), fingerprint);
  writeFileSync(join(stateDir, "status.json"), JSON.stringify(report, null, 2));
  process.exit(0);
}

writeFileSync(join(stateDir, "status.json"), JSON.stringify({ ...report, failures }, null, 2));
process.stderr.write(
  `The dev-hub gate is red. Fix these before finishing:\n\n${failures.join("\n\n")}\n`,
);
process.exit(2);
