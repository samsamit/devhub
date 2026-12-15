#!/usr/bin/env node
// tasks-source: a Custom connector over a JSON file of tasks (settings.file).
// The example in docs/specs/connectors.md 12.3, and the Custom kind's fake in
// its tests: one file instead of teams, no update times (a hash marks a
// change), no URL, no comments, numbers as ids. Copy and change it freely.
//
//   { "tasks": [{ "n": 7, "text": "Fix the login timeout", "done": false,
//                 "tags": ["auth"], "due": "2026-12-10", "notes": "Seen on Safari." }] }
import { createHash } from "node:crypto";
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";

const verb = process.argv.at(-1);
const input = JSON.parse(readFileSync(0, "utf8"));
// The file comes from the arguments (`--file <path>`) or the connection's settings.
const at = process.argv.indexOf("--file");
const file = at > 0 ? process.argv[at + 1] : input.settings.file;
const out = (value) => process.stdout.write(JSON.stringify(value));
const fail = (kind, message) => out({ error: { kind, message } });
const read = () => JSON.parse(readFileSync(file, "utf8")).tasks;
const record = (t) => ({
  id: String(t.n),
  version: createHash("sha256").update(JSON.stringify(t)).digest("hex"),
  key: `TODO-${t.n}`,
  title: t.text,
  state: t.done ? { name: "Done", category: "done" } : { name: "Open", category: "open" },
  matches: !input.link?.rule?.tag || (t.tags ?? []).includes(input.link.rule.tag),
  data: t,
});

try {
  if (verb === "describe")
    out({
      label: "Tasks",
      writes: ["title", "state"],
      comments: false,
      rule: [{ name: "tag", label: "Only tasks tagged", type: "text" }],
    });
  else if (verb === "check") out({ account: file, canWrite: true });
  else if (verb === "targets")
    out({
      targets: [
        {
          id: "file",
          key: "TODO",
          name: file,
          states: [
            { name: "Open", category: "open" },
            { name: "Done", category: "done" },
          ],
        },
      ],
    });
  else if (verb === "changed") {
    const mtime = String(statSync(file).mtimeMs);
    const records = input.cursor === mtime ? [] : read().map(record);
    out({ records, next: null, cursor: mtime, complete: records.length > 0 });
  } else if (verb === "get") {
    const all = new Map(read().map((t) => [String(t.n), t]));
    out({
      records: input.ids.filter((i) => all.has(i)).map((i) => record(all.get(i))),
      missing: input.ids.filter((i) => !all.has(i)),
    });
  } else if (verb === "push") {
    const tasks = read();
    const t = tasks.find((x) => String(x.n) === input.id);
    if (!t) fail("source", `no task ${input.id}`);
    else {
      if (input.change.title !== undefined) t.text = input.change.title;
      if (input.change.state !== undefined) t.done = input.change.state === "Done";
      writeFileSync(`${file}.tmp`, JSON.stringify({ tasks }, null, 2));
      renameSync(`${file}.tmp`, file);
      out({ record: record(t) });
    }
  } else fail("source", `unknown verb ${verb}`);
} catch (e) {
  fail("source", `can't read ${file}: ${e.code ?? "not JSON"}`);
}
