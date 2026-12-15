// What the room produced, read from its log (docs/specs/room-one-chat.md 5.1).

import { expect, it } from "vite-plus/test";
import type { Message, Room } from "../contract.ts";
import { resultsOf } from "./results.ts";

const room = {
  members: [{ name: "lead" }, { name: "planner" }, { name: "gone", removedAt: "x" }],
} as Room;
const log = (...said: [from: string, text: string][]) =>
  said.map(
    ([from, text], i) =>
      ({ seq: i + 1, from, to: "lead", text, recipients: {}, createdAt: "t" }) as Message,
  );
const read = (...said: [string, string][]) =>
  resultsOf(log(...said), room).map((r) =>
    r.kind === "page"
      ? `#${r.seq} page ${r.page}`
      : `#${r.seq} ${r.title}${r.verdict ? ` (${r.verdict})` : ""}`,
  );

it("lists members' titled messages, newest first, the short ones and those who left too", () => {
  expect(
    read(
      ["planner", "## Plan, draft 1\n\nThe table."],
      ["gone", "# Findings"],
      ["planner", "No title"],
      ["lead", "# The lead's"],
      ["user", "# Mine"],
      ["planner", "## Verdict: ready"],
    ),
  ).toEqual(["#6 Verdict: ready (ready)", "#2 Findings", "#1 Plan, draft 1"]);
});

it("lists each page once, where it was linked last, whoever linked it; not one shown as code", () => {
  expect(
    read(
      ["planner", "[Plan](devhub:page/a)"],
      ["lead", "See [the plan](devhub:page/a?project=p) and [notes](devhub:page/b)"],
      ["user", "`[x](devhub:page/c)` and [T-1](devhub:ticket/T-1)"],
      ["planner", "```\n[y](devhub:page/d)\n```"],
      ["planner", '``a ` [z](devhub:page/e)`` then a lone ` and [Plan [v2]](devhub:page/f "x")'],
      ["planner", "```\n[never closed](devhub:page/g)"],
    ),
  ).toEqual(["#5 page f", "#2 page a", "#2 page b"]);
});

it("reads one huge message without stalling", () => {
  const start = performance.now();
  read(
    ["planner", `# a${" ".repeat(20_000)}b`],
    ["planner", `devhub:page/ ${"\n".repeat(50_000)}${"[".repeat(50_000)}${"` ``".repeat(20_000)}`],
  );
  expect(performance.now() - start).toBeLessThan(1000);
});
