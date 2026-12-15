// The remark pass behind live mentions (docs/specs/mentions.md 2): turns each
// mention a kind recognises in a chat's plain text into a `devhub:` link,
// which Markdown's link renderer shows as that kind's chip. Never inside
// fenced code or a link; inline code only when the whole span is one mention.

import {
  findMentions,
  formatMention,
  type FoundMention,
  type MentionFinder,
  type MentionScope,
} from "../../mentions.ts";

/** The few Markdown syntax tree fields this pass reads and writes. */
type Node = {
  type: string;
  value?: string;
  url?: string;
  children?: Node[];
  data?: { hProperties?: Record<string, string> };
};

/** Marks a link this pass made, so the chip knows it was recognised, not written. */
export const RECOGNISED = "data-mention";

const link = (m: FoundMention, children: Node[]): Node => ({
  type: "link",
  url: formatMention(m.kind, m.target, m.params),
  children,
  data: { hProperties: { [RECOGNISED]: "text" } },
});

function splitText(value: string, found: FoundMention[]): Node[] {
  const out: Node[] = [];
  let at = 0;
  for (const m of found) {
    if (m.index > at) out.push({ type: "text", value: value.slice(at, m.index) });
    out.push(link(m, [{ type: "text", value: value.slice(m.index, m.index + m.length) }]));
    at = m.index + m.length;
  }
  if (at < value.length) out.push({ type: "text", value: value.slice(at) });
  return out;
}

/** Skipped whole: what the agent meant literally, and what is a link already. */
const SKIP = new Set(["code", "link", "linkReference", "definition", "html"]);

/** A remark plugin that recognises the given kinds' mentions in `scope`. */
export function remarkMentions(
  finders: readonly { kind: string; find: MentionFinder }[],
  scope: MentionScope,
) {
  const visit = (node: Node) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child): Node[] => {
      if (SKIP.has(child.type)) return [child];
      if (child.type === "text" && child.value) {
        const found = findMentions(child.value, finders, scope);
        return found.length > 0 ? splitText(child.value, found) : [child];
      }
      if (child.type === "inlineCode" && child.value) {
        const value = child.value.trim();
        const [only, ...more] = findMentions(value, finders, scope);
        const whole = only && more.length === 0 && only.index === 0 && only.length === value.length;
        return whole ? [link(only, [child])] : [child];
      }
      visit(child);
      return [child];
    });
  };
  return () => (tree: Node) => {
    if (finders.length > 0) visit(tree);
  };
}
