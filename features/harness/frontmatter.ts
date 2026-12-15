// A Claude markdown file's YAML frontmatter, read as Claude Code reads it:
// a `---` block at the very top. A broken block is reported as a problem,
// never thrown.

import { parse } from "yaml";

export type Parsed = {
  /** The frontmatter's fields; null when the file has none or it doesn't parse. */
  frontmatter: Record<string, unknown> | null;
  /** The text after the frontmatter. */
  body: string;
  problems: string[];
};

const OPEN = /^---[ \t]*\r?\n/;
const CLOSE = /^---[ \t]*$/m;

export function parseFrontmatter(text: string): Parsed {
  const open = OPEN.exec(text);
  if (!open) return { frontmatter: null, body: text, problems: [] };
  const rest = text.slice(open[0].length);
  const close = CLOSE.exec(rest);
  if (!close) {
    return { frontmatter: null, body: text, problems: ["frontmatter has no closing ---"] };
  }
  const yaml = rest.slice(0, close.index);
  const body = rest.slice(close.index + close[0].length).replace(/^\r?\n/, "");
  let data: unknown;
  try {
    data = parse(yaml);
  } catch (e) {
    const message = e instanceof Error ? e.message.split("\n")[0] : String(e);
    return { frontmatter: null, body, problems: [`frontmatter is not valid YAML: ${message}`] };
  }
  if (data === null || data === undefined) return { frontmatter: {}, body, problems: [] };
  if (typeof data !== "object" || Array.isArray(data)) {
    return { frontmatter: null, body, problems: ["frontmatter is not a list of fields"] };
  }
  return { frontmatter: data as Record<string, unknown>, body, problems: [] };
}
