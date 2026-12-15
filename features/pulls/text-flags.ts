// What a Markdown body does on GitHub that a proposal's preview doesn't show (pr-proposals.md 4),
// the same for the card and for what pulls.propose tells the agent. Read off the tree of the
// parser the preview itself uses, never off patterns over the text: what GitHub takes for code,
// a tag or a link's target is the parser's to say, and it stays linear on hostile text.
// Pure and browser-safe.

import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

/** Something a body does on GitHub that the card's Markdown preview doesn't show. */
export type TextFlag = {
  kind: "html" | "comment" | "image" | "link" | "mention" | "hidden";
  /** What it is, as found, its long parts cut. */
  detail: string;
  /** A link whose words read as an address, which its target isn't. */
  posing?: true;
};

/** The most flags of one kind said one by one; the rest are counted. */
const PER_KIND = 20;

/** Bidi controls, zero-width and other invisible format characters. */
// Combining marks and variation selectors alone are what this looks for.
const HIDDEN_CLASS = [
  "\\u00ad\\u061c\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff",
  "\\u034f\\u115f\\u1160\\u17b4\\u17b5\\u2028\\u2029\\u3164\\uffa0\\ufe00-\\ufe0f",
  "\\u{e0000}-\\u{e007f}\\u{e0100}-\\u{e01ef}",
].join("");
const HIDDEN_ALL = new RegExp(`[${HIDDEN_CLASS}]`, "gu");

/** The text with each invisible character written as `\u{…}`, for a text box that shows them. */
export const escapeHidden = (text: string) =>
  text.replace(HIDDEN_ALL, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/** Hosts whose images GitHub shows from its own servers. */
const GITHUB_HOST = /(^|\.)(github\.com|githubusercontent\.com|githubassets\.com)$/i;

const urlOf = (url: string): URL | null => {
  try {
    // GitHub's renderer encodes a backslash; URL would read it as a slash, another host.
    const plain = url.replaceAll("\\", "%5C");
    return new URL(plain.startsWith("//") ? `https:${plain}` : plain);
  } catch {
    return null;
  }
};
const outside = (url: string) => !GITHUB_HOST.test(urlOf(url)?.hostname ?? "");

const cut = (s: string, max = 200) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** An address with its host said when it is cut or the host hides behind a user name. */
function address(url: string): string {
  const parsed = urlOf(url);
  const unclear = parsed?.host && (url.length > 200 || parsed.username || parsed.password);
  return unclear ? `${cut(url)} (on ${parsed.host})` : cut(url);
}

/** A raw HTML piece's comments and what is left of it without them. */
function splitComments(html: string): { comments: string[]; rest: string } {
  const comments: string[] = [];
  let rest = "";
  let at = 0;
  for (;;) {
    const from = html.indexOf("<!--", at);
    if (from < 0) return { comments, rest: rest + html.slice(at) };
    rest += html.slice(at, from);
    const end = html.indexOf("-->", from + 2);
    comments.push(html.slice(from, end < 0 ? undefined : end + 3));
    if (end < 0) return { comments, rest };
    at = end + 3;
  }
}

/** A node's words, an image's alt text for them. */
function wordsOf(node: Nodes): string {
  if ("value" in node) return node.value;
  if ("alt" in node) return node.alt ?? "";
  return "children" in node ? node.children.map(wordsOf).join("") : "";
}

/**
 * What a Markdown body does on GitHub that the preview doesn't show: raw HTML (GitHub renders
 * it; the preview drops it), text GitHub hides but is sent (HTML comments, definitions nothing
 * uses, what follows a code fence's language), images from outside GitHub (GitHub fetches
 * them), links whose target isn't their text, mentions of people, teams and other repos'
 * issues (they notify or link), and invisible characters.
 */
export function textFlags(text: string): TextFlag[] {
  const found = new Map<TextFlag["kind"], Map<string, TextFlag>>();
  const add = (kind: TextFlag["kind"], detail: string, posing = false) => {
    const of = found.get(kind) ?? new Map<string, TextFlag>();
    found.set(kind, of.set(detail, posing ? { kind, detail, posing } : { kind, detail }));
  };
  const hidden = (s: string) => {
    for (const [c] of s.matchAll(HIDDEN_ALL)) add("hidden", escapeHidden(c));
  };
  hidden(text);

  const nodes: Nodes[] = [];
  const todo: Nodes[] = [
    fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }),
  ];
  for (let node = todo.pop(); node; node = todo.pop()) {
    nodes.push(node);
    if ("children" in node) todo.push(...node.children.toReversed());
  }
  // The first definition of a name counts, as on GitHub.
  const defined = new Map<string, string>();
  const used = new Set<string>();
  const noted = new Set<string>();
  const idle = new Set<Nodes>();
  for (const n of nodes) {
    if (n.type === "definition") {
      if (defined.has(n.identifier)) idle.add(n);
      else defined.set(n.identifier, n.url);
    }
    if (n.type === "linkReference" || n.type === "imageReference") used.add(n.identifier);
    if (n.type === "footnoteReference") noted.add(n.identifier);
  }
  const target = (n: { url: string } | { identifier: string }) =>
    "url" in n ? n.url : (defined.get(n.identifier) ?? "");

  for (const n of nodes) {
    switch (n.type) {
      case "html": {
        const { comments, rest } = splitComments(n.value);
        for (const c of comments) add("comment", cut(c));
        // Media a tag fetches: any address in it (src, srcset, poster…) from outside GitHub.
        if (/<(img|source|video|audio|picture|image|input)/i.test(rest)) {
          for (const [url] of rest.matchAll(/(?:https?:)?\/\/[^\s"'<>,]{1,2000}/gi)) {
            if (outside(url)) add("image", address(url));
          }
        }
        if (rest.trim()) add("html", cut(rest.trim()));
        break;
      }
      case "image":
      case "imageReference":
        if (outside(target(n))) add("image", address(target(n)));
        break;
      case "link":
      case "linkReference": {
        const words = wordsOf(n).trim();
        const url = target(n);
        const same = [words, `http://${words}`, `mailto:${words}`].includes(url);
        if (!same) add("link", `${cut(words, 80)} → ${address(url)}`, /\w\.\w/.test(words));
        break;
      }
      case "definition":
        if (!used.has(n.identifier) || idle.has(n))
          add("comment", `[${cut(n.label ?? "", 80)}]: ${cut(n.url)}`);
        else if (n.title) add("comment", cut(n.title));
        break;
      case "footnoteDefinition":
        if (!noted.has(n.identifier)) add("comment", `[^${cut(n.label ?? "", 80)}]`);
        break;
      case "table":
        // Cells past the header's columns are in the text only.
        for (const row of n.children.slice(1)) {
          const extra = row.children.slice(n.children[0]!.children.length);
          if (extra.length > 0) add("comment", cut(extra.map(wordsOf).join(" | ")));
        }
        break;
      case "code":
        if (n.meta) add("comment", cut(n.meta));
        break;
      case "text":
        // Written as an entity (`&#64;bob`) they are in the text as GitHub reads it.
        hidden(n.value);
        for (const m of n.value.matchAll(
          /(?<![A-Za-z0-9@/])@([A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\/[\w.-]{1,100})?)/g,
        )) {
          add("mention", `@${m[1]!.replace(/-{1,39}$/, "")}`);
        }
        for (const [ref] of n.value.matchAll(
          /(?<![\w./-])[A-Za-z0-9][\w-]{0,38}\/[\w.-]{1,100}#\d{1,12}\b/g,
        )) {
          add("mention", ref);
        }
        break;
    }
  }
  return [...found].flatMap(([kind, details]) => {
    // Those that pose first: the count never hides one.
    const all = [...details.values()];
    const said = [...all.filter((f) => f.posing), ...all.filter((f) => !f.posing)].slice(
      0,
      PER_KIND,
    );
    const more = details.size - said.length;
    return more > 0 ? [...said, { kind, detail: `… and ${more} more` }] : said;
  });
}

/** The most characters one proposal's texts hold in all. */
export const TEXTS_MAX = 60_000;
/** The most emphasis marks and brackets in one block: the parser's time grows with their square. */
const MARKS_MAX = 1000;
/** The deepest quotes and lists may nest: the parser and the preview call themselves for each. */
const DEPTH_MAX = 60;
/** The most table cells: a short row is filled up to the header's columns. */
const CELLS_MAX = 5000;

/**
 * Why a text is too tangled to parse, null when it isn't. The preview and textFlags both parse
 * what an agent wrote, so a text made to hang them is refused before either. Linear.
 */
export function tangled(text: string): string | null {
  let marks = 0;
  let columns = 0;
  let cells = 0;
  // Markdown ends a line at a lone \r too.
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (!line.trim()) {
      marks = 0;
      columns = 0;
      continue;
    }
    const opening = /^[ \t>\-+*.)\d]*/.exec(line)![0];
    // A list inside a list is a mark on this line, or two columns of indent under one before.
    let depth = 0;
    for (const c of opening)
      depth += c === " " ? 0.5 : c === "\t" ? 2 : />|[-+*.)]/.test(c) ? 1 : 0;
    const rule = /^([-*])(?:[ \t]*\1)*$/.test(line.trim());
    if (depth > DEPTH_MAX && !rule) return `quotes or lists over ${DEPTH_MAX} deep`;
    if (/^[\s>|:-]+$/.test(line) && line.includes("-")) {
      columns = Math.max(columns, line.split("|").length);
    }
    cells += columns;
    if (cells > CELLS_MAX) return `tables of more than ${CELLS_MAX} cells`;
    for (const c of line) if ("*_~[]".includes(c)) marks++;
    if (marks > MARKS_MAX && !rule) {
      return `more than ${MARKS_MAX} of * _ ~ [ ] without a blank line between`;
    }
  }
  return null;
}

/** Each text a proposed action sends, with where it is, for its flags. */
export function bodiesOf(
  actions: readonly { kind: string; body?: string; comments?: readonly { body: string }[] }[],
): { where: string; body: string }[] {
  return actions.flatMap((a, i) => [
    ...(a.body ? [{ where: `action ${i + 1} (${a.kind})`, body: a.body }] : []),
    ...(a.comments ?? []).map((c, k) => ({
      where: `action ${i + 1} (${a.kind}), line comment ${k + 1}`,
      body: c.body,
    })),
  ]);
}
