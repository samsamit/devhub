// The D13 stress scenario: dev-hub with 50 sessions streaming at once, for a
// manual check that the UI stays smooth. Claude is the fake SDK (no real
// sessions, no sign-in), driven here like a busy afternoon: text streams in
// token by token, tools run, turns end and new ones start.
//
//   pnpm stress    builds the UI, then runs this file
//
// Then open the printed URL, open a session in each pane and record a few
// seconds in the browser's performance panel: frames should stay near 16 ms.
//
// Data goes to a fresh scratch folder, never ~/.dev-hub. Settings:
//   DEV_HUB_PORT       port (default 5470)
//   DEV_HUB_HOME       data folder (default: a new folder under the OS temp dir)
//   STRESS_SESSIONS    sessions streaming at once (default 50)
//   STRESS_TOKENS      tokens per second per session (default 20)

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sdk, type FakeRun } from "@dev-hub/feature-sessions/fake-sdk";
import { scratchHome, startScratchHub } from "./scratch.ts";

const port = Number(process.env.DEV_HUB_PORT ?? 5470);
const sessions = Number(process.env.STRESS_SESSIONS ?? 50);
const tokensPerSecond = Number(process.env.STRESS_TOKENS ?? 20);
const home = scratchHome("stress");
const { server, pairing, fake, call, shutdown: stop } = await startScratchHub("stress", home, port);

// --- What the fake Claude says ------------------------------------------------

const PROSE = [
  "I read the session list first. Durations come from `formatDuration`, which prints raw milliseconds,",
  "so a ten-minute turn shows as 600000 ms. I'll make it readable and keep the short cases exact.",
  "The change is small: below a second stays in ms, under a minute shows one decimal, and longer",
  "runs round to whole minutes. Tests cover each branch, including the edges at 999 and 60000 ms.",
  "",
  "```ts",
  "export function formatDuration(ms: number): string {",
  "  if (ms < 1000) return `${ms} ms`;",
  "  const s = ms / 1000;",
  "  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min`;",
  "}",
  "```",
  "",
  "- **Callers**: the sidebar row, the result footer and the CLI's `sessions list`.",
  "- **Risk**: none outside formatting; no stored data changes.",
  "",
  "",
].join("\n");
const TOKENS = PROSE.split(/(?<=\s)/);

/** One fake session's progress through its turns. */
type Driver = { run: FakeRun; message: number; token: number; words: number; restAt: number };
const drivers: Driver[] = [];

function begin(d: Driver) {
  d.message += 1;
  d.token = 0;
  d.words = 60 + Math.floor(Math.random() * 240);
  d.run.push(sdk.streamStart(`m${d.message}`));
  d.run.push(sdk.blockStart(0, "text"));
}

/** Ends the streaming message; every few messages a tool runs, every few more the turn ends. */
function finish(d: Driver) {
  const id = `m${d.message}`;
  const text = Array.from({ length: d.token }, (_, i) => TOKENS[i % TOKENS.length]).join("");
  d.run.push(sdk.blockStop(0));
  d.run.push(sdk.assistant(id, [sdk.text(text)]));
  if (d.message % 3 === 0) {
    const tool = `toolu_${id}_${drivers.indexOf(d)}`;
    d.run.push(sdk.assistant(`${id}-tool`, [sdk.toolUse(tool, "Bash", { command: "pnpm test" })]));
    d.run.push(sdk.toolResult(tool, "Tests 468 passed (468)"));
  }
  if (d.message % 5 === 0) {
    d.run.push(sdk.result(`r-${id}-${drivers.indexOf(d)}`));
    d.restAt = Date.now() + 2000 + Math.random() * 4000;
  } else begin(d);
}

function tick(now: number) {
  // Sessions started in the UI join in too.
  for (const run of fake.runs.slice(drivers.length)) {
    const d: Driver = { run, message: 0, token: 0, words: 0, restAt: 0 };
    drivers.push(d);
    run.push(sdk.init(`stress-${drivers.length}`));
    begin(d);
  }
  for (const d of drivers) {
    if (d.run.closed) continue;
    if (d.restAt > 0) {
      if (now < d.restAt) continue;
      d.restAt = 0;
      begin(d);
      continue;
    }
    d.run.push(sdk.delta(0, TOKENS[d.token % TOKENS.length]!));
    d.token += 1;
    if (d.token >= d.words) finish(d);
  }
}

// --- Start ----------------------------------------------------------------------

const folder = join(home, "stress-project");
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, "README.md"), "A scratch project for dev-hub's stress scenario.\n");
const { project } = (await call("projects.add", { path: folder })) as {
  project: { id: string };
};
for (let i = 0; i < sessions; i++) {
  await call("sessions.start", { projectId: project.id, prompt: `Stress task ${i + 1}` });
}
const timer = setInterval(() => tick(Date.now()), 1000 / tokensPerSecond);

console.log(
  `dev-hub stress: ${sessions} sessions streaming ${tokensPerSecond} tokens/s each\n` +
    `  open http://localhost:${server.port} with the pairing link below\n  data: ${home}\n  Ctrl+C stops`,
);
pairing.showLink();

async function shutdown() {
  clearInterval(timer);
  await stop();
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
