// Claude Code's settings schema: schemastore's claude-code-settings.json
// (https://json.schemastore.org/claude-code-settings.json, fetched
// 2026-11-20), the one Claude Code's docs point editors at; refresh the file
// to pick up new settings. settings-edit.ts checks changes against it and
// settings.ts takes each setting's description from it.

import { readFileSync } from "node:fs";

type Node = {
  $ref?: string;
  description?: string;
  properties?: Record<string, Node>;
  additionalProperties?: Node | boolean;
  anyOf?: Node[];
  oneOf?: Node[];
};

let json: Record<string, unknown> | undefined;

/** The schema as parsed JSON, read on first use. Callers must not change it. */
export function settingsSchemaJson(): Record<string, unknown> {
  json ??= JSON.parse(
    readFileSync(new URL("./claude-settings.schema.json", import.meta.url), "utf8"),
  ) as Record<string, unknown>;
  return json;
}

const ENV_TEXT = "An environment variable Claude Code sessions get.";

/** Sentences of the schema's text that are notes for its maintainers or docs pointers, not what a setting does. */
const NOISE = /^(?:See https?:|Example:|On Claude Code v\d)|UNDOCUMENTED/;

/**
 * The schema's description in plain words: its first line (later lines list
 * enum values one by one), without docs links, examples and maintainer notes.
 */
export function plainDescription(text: string): string | null {
  const first = text.split("\n").find((line) => line.trim()) ?? "";
  const kept = first
    .split(/(?<=[.!?])\s+(?=[A-Z"'])/)
    .filter((sentence) => !NOISE.test(sentence.trim()));
  return kept.join(" ").replace(/\s+/g, " ").trim() || null;
}

/**
 * What the schema says a dotted settings key does (`model`,
 * `permissions.allow`, `hooks.PostToolUse`). A key inside a map (a plugin in
 * `enabledPlugins`, a model id in `modelOverrides`) gets the map's text, an
 * `env.*` key a line of its own; null for a key the schema doesn't describe.
 */
export function describeSetting(key: string): string | null {
  const root = settingsSchemaJson() as Node & { $defs?: Record<string, Node> };
  /** `node` with its $refs followed, and for an anyOf/oneOf the branch that has fields. */
  const resolve = (node: Node | undefined): Node | undefined => {
    for (let hops = 0; node?.$ref && hops < 10; hops++) {
      const ref = /^#\/\$defs\/(.+)$/.exec(node.$ref)?.[1];
      node = ref ? root.$defs?.[ref] : undefined;
    }
    const branches = node && !node.properties ? (node.anyOf ?? node.oneOf) : undefined;
    const withFields = branches?.map(resolve).find((b) => b?.properties);
    return withFields ?? node;
  };
  const segments = key.split(".");
  if (segments[0] === "env" && segments.length > 1) return ENV_TEXT;
  let node: Node | undefined = root;
  /** The description of the map the walk is inside, for keys the map's entries don't describe. */
  let mapText: string | null = null;
  for (const segment of segments) {
    const at = resolve(node);
    const field = at?.properties?.[segment];
    const extra = at?.additionalProperties;
    if (field) {
      node = field;
    } else if (typeof extra === "object") {
      const text = node?.description ?? at?.description;
      if (text) mapText = plainDescription(text);
      node = extra;
    } else {
      return mapText;
    }
  }
  const text = node?.description ?? resolve(node)?.description;
  return (text ? plainDescription(text) : null) ?? mapText;
}
