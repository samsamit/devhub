// A candidate's agent file, read as Claude Code reads it: its frontmatter,
// the fields it asks for that widen what agents may do, and dropping some of
// those for a hire. Pure: no files, no verbs.

import { isAlias, isMap, isScalar, parse, parseDocument, visit } from "yaml";
import type { Ask } from "./contract.ts";

/** An agent's name, as harness.create takes it. */
export const NAME = /^[a-z0-9-]{1,64}$/;
/** Under the 60,000 characters an in-session tool's result keeps, so a chat's card can read it. */
export const MAX_CONTENT = 50_000;

/** Fields that only describe the agent or pick its model; everything else is asked for. */
const PLAIN = new Set(["name", "description", "model", "effort", "systemPrompt", "color"]);

/** Fields Claude Code ignores in plugin agents, and rooms never pass on (agent-teams §5.4). */
const IGNORED =
  "Claude Code ignores this in library agents (a plugin's), and rooms never pass it on.";
const NOTES: Record<string, string> = {
  permissionMode: IGNORED,
  hooks: IGNORED,
  mcpServers: IGNORED,
  tools: "Limits the agent to these tools; without it the agent gets every tool.",
  skills: "Skills loaded into the agent's context when it starts.",
};

export type Parsed = {
  frontmatter: Record<string, unknown>;
  /** The YAML between the --- lines. */
  yaml: string;
  body: string;
};

const OPEN = /^---[ \t]*\r?\n/;
const CLOSE = /^---[ \t]*$/m;

/** The file's parts, or what is wrong with it as a candidate. */
export function parseAgent(content: string): Parsed | { problem: string } {
  if (content.length > MAX_CONTENT) {
    return { problem: `the file is over ${MAX_CONTENT / 1000} KB` };
  }
  const open = OPEN.exec(content);
  if (!open) return { problem: "the file needs YAML frontmatter between --- lines first" };
  const rest = content.slice(open[0].length);
  const close = CLOSE.exec(rest);
  if (!close) return { problem: "the frontmatter has no closing ---" };
  const yaml = rest.slice(0, close.index);
  const body = rest.slice(close.index + close[0].length).replace(/^\r?\n/, "");
  let data: unknown;
  try {
    data = parse(yaml);
  } catch (e) {
    const message = e instanceof Error ? e.message.split("\n")[0] : String(e);
    return { problem: `the frontmatter is not valid YAML: ${message}` };
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { problem: "the frontmatter is not a list of fields" };
  }
  return { frontmatter: data as Record<string, unknown>, yaml, body };
}

/** The checks a candidate passes before it is stored; the hire runs harness's own too. */
export function checkAgent(content: string): Parsed | { problem: string } {
  const parsed = parseAgent(content);
  if ("problem" in parsed) return parsed;
  const fm = parsed.frontmatter;
  // A merge key can bring in fields that don't show where they are named.
  if ("<<" in fm || /^\s*<<\s*:/m.test(parsed.yaml)) {
    return { problem: "the frontmatter uses a YAML << merge key; write each field out" };
  }
  // Anchors, aliases and keys that aren't plain text hide which fields a file names, so a
  // field the person drops could stay: every field is written out by name.
  const doc = parseDocument(parsed.yaml);
  let hidden = false;
  visit(doc, {
    Alias: () => {
      hidden = true;
      return visit.BREAK;
    },
    Node: (_key, node) => {
      if ("anchor" in node && node.anchor) {
        hidden = true;
        return visit.BREAK;
      }
      return undefined;
    },
  });
  const plainKeys =
    isMap(doc.contents) &&
    doc.contents.items.every(
      (pair) => isScalar(pair.key) && !isAlias(pair.key) && typeof pair.key.value === "string",
    );
  if (hidden || !plainKeys) {
    return {
      problem: "the frontmatter uses YAML anchors, aliases or non-text keys; write each field out",
    };
  }
  if (typeof fm.name !== "string" || !NAME.test(fm.name)) {
    return {
      problem: "name must be the agent's name: lowercase letters, digits and hyphens (at most 64)",
    };
  }
  if (typeof fm.description !== "string" || fm.description.trim() === "") {
    return {
      problem: "description is missing: Claude Code needs it to know when to use the agent",
    };
  }
  if (parsed.body.trim() === "") return { problem: "the file has no prompt after its frontmatter" };
  return parsed;
}

const shown = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value, null, 0);

/** The fields the file asks for that widen what agents may do, in file order. */
export function asksOf(frontmatter: Record<string, unknown>): Ask[] {
  return Object.keys(frontmatter)
    .filter((field) => !PLAIN.has(field))
    .map((field) => ({
      field,
      value: shown(frontmatter[field]),
      note: NOTES[field] ?? null,
    }));
}

/** The file with these frontmatter fields left out; the rest of it unchanged. */
export function dropFields(content: string, fields: readonly string[]): string {
  if (fields.length === 0) return content;
  const parsed = parseAgent(content);
  if ("problem" in parsed) return content;
  const doc = parseDocument(parsed.yaml);
  if (!isMap(doc.contents)) return content;
  doc.contents.items = doc.contents.items.filter(
    (pair) => !(isScalar(pair.key) && fields.includes(String(pair.key.value))),
  );
  return `---\n${doc.toString()}---\n${parsed.body}`;
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/** The summary fields a candidate shows, from its frontmatter. */
export function summaryOf(frontmatter: Record<string, unknown>) {
  return {
    description: text(frontmatter.description),
    model: text(frontmatter.model),
    effort: text(frontmatter.effort),
  };
}
