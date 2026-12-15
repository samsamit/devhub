// Human-readable output for the CLI: `--pretty` results, the verb list and a
// verb's help. The default output stays JSON, for scripts.

import type { VerbInfo } from "@dev-hub/core/server";

const scalar = (v: unknown) =>
  typeof v === "string" ? (v.includes("\n") ? JSON.stringify(v) : v) : String(v);

const isScalar = (v: unknown) => v === null || typeof v !== "object";

/** A compact, YAML-like view of any JSON value. */
export function pretty(value: unknown, indent = ""): string {
  if (isScalar(value)) return `${indent}${scalar(value)}`;
  if (Array.isArray(value)) {
    if (value.length === 0) return `${indent}(none)`;
    return value
      .map((item) => {
        if (isScalar(item)) return `${indent}- ${scalar(item)}`;
        const inner = pretty(item, `${indent}  `);
        return `${indent}- ${inner.slice(indent.length + 2)}`;
      })
      .join("\n");
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return `${indent}(empty)`;
  return entries
    .map(([key, v]) =>
      isScalar(v) || (Array.isArray(v) && v.length === 0)
        ? `${indent}${key}: ${isScalar(v) ? scalar(v) : "(none)"}`
        : `${indent}${key}:\n${pretty(v, `${indent}  `)}`,
    )
    .join("\n");
}

export function verbList(verbs: readonly VerbInfo[]): string {
  const width = Math.max(...verbs.map((v) => v.name.length));
  return verbs
    .map((v) => `${v.name.padEnd(width)}  ${v.risk.padEnd(7)}  ${firstSentence(v.description)}`)
    .join("\n");
}

const firstSentence = (text: string) => text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;

type Prop = { type?: string | string[]; description?: string; enum?: unknown[]; default?: unknown };

export function verbHelp(verb: VerbInfo): string {
  const schema = verb.input as { properties?: Record<string, Prop>; required?: string[] };
  const required = new Set(schema.required ?? []);
  const props = Object.entries(schema.properties ?? {});
  const secret = verb.secret ?? [];
  const lines = [`devhub ${verb.name}  (risk: ${verb.risk})`, "", verb.description, ""];
  if (props.length === 0) {
    lines.push("Input: none.");
  } else {
    lines.push("Input:");
    for (const [name, p] of props) {
      const type = p.enum
        ? p.enum.map((e) => JSON.stringify(e)).join(" | ")
        : [p.type ?? "json"].flat().join(" | ");
      const flags = [required.has(name) && p.default === undefined ? "required" : "optional"];
      if (p.default !== undefined) flags.push(`default ${JSON.stringify(p.default)}`);
      if (secret.includes(name)) flags.push("secret");
      lines.push(`  --${name} <${type}>  (${flags.join(", ")})`);
      if (p.description) lines.push(`      ${p.description}`);
    }
  }
  if (!verb.agents) {
    lines.push(
      "",
      "Only the person calls it, in the dev-hub UI: the CLI calls as an agent, since a",
      "session could run it too (ADR 0006).",
    );
  }
  lines.push("", `Full schema: devhub help ${verb.name} --json`);
  return lines.join("\n");
}
