#!/usr/bin/env node
// pages-enrichment: a Custom enrichment (docs/specs/enrichment.md 3, 8) over a
// JSON file saying which pages each ticket has published, as a review tool's
// command might. It prints final values, URLs included: dev-hub computes nothing.
// The fake behind the enrichment tests and the demo; copy and change it freely.
//
//   --file <path>   { "ENG-1": { "triage": true, "approach": true, "pr": false } }
//                   { "signedOut": true } answers every ticket with a key error.
//   --base <url>    where the pages are, e.g. https://review.example.app/p
//   --delay <ms>    waits before answering enrich (tests: a slow command)
// A ticket's { "leak": true } puts the connection's secret in its plan link (tests: scrubbing).
import { readFileSync } from "node:fs";

const verb = process.argv.at(-1);
const input = JSON.parse(readFileSync(0, "utf8"));
const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const file = arg("--file");
const base = arg("--base") ?? "https://pages.example/p";
const out = (value) => process.stdout.write(JSON.stringify(value));

if (verb === "describe")
  out({
    label: "Pages",
    writes: [],
    comments: false,
    rule: [],
    enriches: true,
    catalogue: [
      { name: "triage", label: "Triage", type: "text" },
      { name: "plan", label: "Plan", type: "text" },
      { name: "pr", label: "PR", type: "text" },
    ],
  });
else if (verb === "check") out({ account: file, canWrite: false });
else if (verb === "targets") out({ targets: [] });
else if (verb === "enrich") {
  const delay = Number(arg("--delay") ?? 0);
  if (delay > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
  const all = JSON.parse(readFileSync(file, "utf8"));
  if (all.signedOut)
    out({ error: { kind: "key", message: "not signed in to the pages: run its doctor" } });
  else {
    const key = input.ticket.key;
    const doc = all[key];
    const page = `${base}/${encodeURIComponent(key)}`;
    out({
      values: {
        triage: doc?.triage ? `${page}?tab=triage` : null,
        plan: doc?.approach ? `${page}${doc.leak ? `#${input.secret}` : ""}` : null,
        pr: doc?.pr ? `${page}?tab=pr` : null,
      },
    });
  }
} else out({ error: { kind: "source", message: `pages-enrichment doesn't answer ${verb}` } });
