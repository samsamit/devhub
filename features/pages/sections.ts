// A page's sections (docs/specs/page-context.md 4, ADR 0008): the parts the
// person can point at, found by one small tag scanner shared by the server (a
// section's brief) and the browser (stamping `data-dh-section` when the page is
// drawn), so both name the same anchors. It only reads: the stored HTML stays
// as written. Pure, no DOM.

/** What a section is, as its chip and brief name it. */
export type SectionKind = "section" | "figure" | "table" | "chart" | "card" | "callout";

export type Section = {
  /** Stable within a revision: the element's own id, a slug of its title, or `<kind>-<n>`. */
  anchor: string;
  kind: SectionKind;
  /** One line; a fallback such as "Table 2" when the page gives none. */
  title: string;
  /** Where its start tag's name ends, for stamping. */
  at: number;
  /** Its tokens: from its start tag up to (not including) its end. */
  from: number;
  to: number;
  /** Its characters in the HTML: from its start tag's "<" up to (not including) `end`. */
  start: number;
  end: number;
};

/** A section's context target: the page's id, a slash, the section's anchor. */
export const sectionTarget = (pageId: string, anchor: string): string => `${pageId}/${anchor}`;

/** The attribute dev-hub stamps on each section's element when it draws a page. */
export const SECTION_ATTR = "data-dh-section";

/** Every token knows its characters in the HTML: from `pos` up to (not including) `stop`. */
type Token = { pos: number; stop: number } & (
  | { type: "start"; name: string; attrs: Record<string, string>; nameEnd: number; self: boolean }
  | { type: "end"; name: string }
  | { type: "text"; text: string }
);

const RAW = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "template",
]);
const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** HTML's common entities and numeric references as text. */
export const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : +name.slice(1);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });

const NAME = /[A-Za-z][^\s/>]*/y;
const ATTR = /\s*([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y;

/** The page as tokens: tags, their attributes, and text; comments and raw text's content skipped. */
function tokenize(html: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  let svg = 0;
  const text = (to: number) => {
    if (to > i) out.push({ pos: i, stop: to, type: "text", text: html.slice(i, to) });
  };
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    text(lt);
    i = lt;
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[i + 1] === "!" || html[i + 1] === "?") {
      const end = html.indexOf(">", i);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    const closing = html[i + 1] === "/";
    NAME.lastIndex = i + (closing ? 2 : 1);
    const m = NAME.exec(html);
    if (!m) {
      // A lone "<" is text.
      out.push({ pos: i, stop: i + 1, type: "text", text: "<" });
      i += 1;
      continue;
    }
    const name = m[0].toLowerCase();
    const nameEnd = NAME.lastIndex;
    let j = nameEnd;
    const attrs: Record<string, string> = {};
    if (!closing) {
      for (;;) {
        // A "/" not closing the tag is space between attributes, as the browser reads it.
        while (
          j < html.length &&
          (/\s/.test(html[j]!) || (html[j] === "/" && html[j + 1] !== ">"))
        ) {
          j++;
        }
        ATTR.lastIndex = j;
        const a = ATTR.exec(html);
        if (!a || a[0].length === 0) break;
        const key = a[1]!.toLowerCase();
        if (!(key in attrs)) attrs[key] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? "");
        j = ATTR.lastIndex;
      }
    }
    const gt = html.indexOf(">", j);
    const end = gt < 0 ? html.length : gt + 1;
    const self = !closing && html[end - 2] === "/";
    const pos = i;
    i = end;
    if (closing) {
      out.push({ pos, stop: end, type: "end", name });
      if (name === "svg" && svg > 0) svg--;
      continue;
    }
    out.push({ pos, stop: end, type: "start", name, attrs, nameEnd, self });
    if (name === "svg" && !self) svg++;
    // Raw text: its content is no markup (an svg's <title> is ordinary markup).
    if (RAW.has(name) && !(name === "title" && svg > 0) && !self) {
      const close = new RegExp(`</${name}\\s*>`, "gi");
      close.lastIndex = i;
      const c = close.exec(html);
      const stop = c ? c.index : html.length;
      if (name === "title" || name === "textarea") {
        out.push({ pos: i, stop, type: "text", text: html.slice(i, stop) });
      }
      i = c ? close.lastIndex : html.length;
      out.push({ pos: stop, stop: i, type: "end", name });
    }
  }
  text(html.length);
  return out;
}

/** The index after the element starting at token `from`: past its matching end tag. */
function elementEnd(tokens: readonly Token[], from: number): number {
  const start = tokens[from] as Extract<Token, { type: "start" }>;
  if (start.self || VOID.has(start.name)) return from + 1;
  let depth = 0;
  for (let k = from; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.type === "start" && t.name === start.name && !t.self) depth++;
    else if (t.type === "end" && t.name === start.name && --depth === 0) return k + 1;
  }
  return tokens.length;
}

const BLOCK =
  /^(p|div|h[1-6]|ul|ol|li|table|tr|section|article|header|footer|pre|blockquote|figure|figcaption|caption|details|summary|dl|dt|dd|title|desc|text)$/;
const SKIP = new Set(["script", "style", "template", "noscript", "textarea"]);

/** Tokens' text without markup: a line per block, `- ` per list item, ` | ` between cells. */
function textOf(tokens: readonly Token[], from: number, to: number): string {
  let out = "";
  let skip = 0;
  for (let k = from; k < to; k++) {
    const t = tokens[k]!;
    if (t.type === "text") {
      if (!skip) out += t.text;
    } else if (SKIP.has(t.name)) {
      if (t.type === "start" && !t.self) skip++;
      else if (t.type === "end" && skip > 0) skip--;
    } else if (t.type === "start" && t.name === "li") out += "\n- ";
    else if (t.name === "br" || t.name === "hr" || BLOCK.test(t.name)) out += "\n";
    else if (t.type === "end" && (t.name === "td" || t.name === "th")) out += " | ";
    else if (t.type === "end" && t.name === "tspan") out += " ";
  }
  return decodeEntities(out)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\| *\n/g, "\n")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const oneLine = (text: string) =>
  text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The first element named in `names` within the tokens, as its text. */
function firstText(tokens: readonly Token[], from: number, to: number, names: RegExp): string {
  for (let k = from; k < to; k++) {
    const t = tokens[k]!;
    if (t.type === "start" && names.test(t.name)) {
      return oneLine(textOf(tokens, k, Math.min(elementEnd(tokens, k), to)));
    }
  }
  return "";
}

const classes = (attrs: Record<string, string>) => new Set((attrs.class ?? "").split(/\s+/));
const CALLOUTS = ["note", "ok", "warn", "danger", "wait"];

function kindOf(t: Extract<Token, { type: "start" }>, inSvg: boolean): SectionKind | null {
  if (inSvg) return null;
  if (t.name === "h2") return "section";
  if (t.name === "figure") return "figure";
  if (t.name === "table") return "table";
  if (t.name === "svg") return "chart";
  const c = classes(t.attrs);
  if (c.has("bars")) return "chart";
  if (c.has("card")) return "card";
  if (!c.has("badge") && CALLOUTS.some((n) => c.has(n))) return "callout";
  return null;
}

const LABEL: Record<SectionKind, string> = {
  section: "Section",
  figure: "Figure",
  table: "Table",
  chart: "Chart",
  card: "Card",
  callout: "Callout",
};

/** The section's kind as a word, e.g. "table". */
export const kindLabel = (kind: SectionKind): string => LABEL[kind].toLowerCase();

const PLAIN_ID = /^[A-Za-z][\w-]{0,63}$/;

function slug(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}

function scan(html: string): { tokens: Token[]; sections: Section[] } {
  const tokens = tokenize(html);
  const sections: Section[] = [];
  const taken = new Set<string>();
  const counts = new Map<SectionKind, number>();
  let svg = 0;
  let heading = "";
  // Inside a chart (a `bars` row tinted `danger`, an svg's parts) nothing is a section of its own.
  let chartUntil = -1;
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.type === "end" && t.name === "svg" && svg > 0) svg--;
    if (t.type !== "start") continue;
    const kind = kindOf(t, svg > 0 || k < chartUntil);
    if (t.name === "svg" && !t.self) svg++;
    const isHeading = /^h[1-6]$/.test(t.name);
    if (!kind) {
      if (isHeading && svg === 0) heading = firstText(tokens, k, elementEnd(tokens, k), /^h[1-6]$/);
      continue;
    }
    let to = elementEnd(tokens, k);
    if (kind === "chart") chartUntil = Math.max(chartUntil, to);
    let title = "";
    if (kind === "section") {
      title = oneLine(textOf(tokens, k, to));
      heading = title;
      // The section runs to the next h1 or h2.
      to = tokens.length;
      for (let n = k + 1; n < tokens.length; n++) {
        const x = tokens[n]!;
        if (x.type === "start" && (x.name === "h1" || x.name === "h2")) {
          to = n;
          break;
        }
      }
    } else if (kind === "figure") {
      title = firstText(tokens, k + 1, to, /^figcaption$/);
    } else if (kind === "table") {
      title = firstText(tokens, k + 1, to, /^caption$/) || heading;
    } else if (t.name === "svg") {
      title = firstText(tokens, k + 1, to, /^title$/) || oneLine(t.attrs["aria-label"] ?? "");
    } else {
      // A bars chart's rows hold its values in <b>: its title is the heading above it.
      title =
        oneLine(t.attrs["aria-label"] ?? "") ||
        (kind === "chart" ? heading : firstText(tokens, k + 1, to, /^(h[1-6]|strong|b)$/));
    }
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    title = title.slice(0, 120);
    const id = t.attrs.id ?? "";
    let anchor = PLAIN_ID.test(id) ? id : slug(title) || `${kind}-${n}`;
    if (taken.has(anchor)) {
      let m = 2;
      while (taken.has(`${anchor}-${m}`)) m++;
      anchor = `${anchor}-${m}`;
    }
    taken.add(anchor);
    sections.push({
      anchor,
      kind,
      title: title || `${LABEL[kind]} ${n}`,
      at: t.nameEnd,
      from: k,
      to,
      start: t.pos,
      // An h2's section runs up to the next h1 or h2; an element to its end tag's end.
      end: kind === "section" ? (tokens[to]?.pos ?? html.length) : tokens[to - 1]!.stop,
    });
  }
  return { tokens, sections };
}

/** The page's sections, in document order. */
export const findSections = (html: string): Section[] => scan(html).sections;

/**
 * The page with `<attr>="<anchor>"` on each section's start tag, for drawing
 * it. The view names the attribute afresh per page it draws
 * (`data-dh-section-<random>`), so markup can't pass a lookalike for a section.
 */
export function stampSections(html: string, attr: string = SECTION_ATTR): string {
  if (!/^data-dh-section(-[0-9a-f]{8,64})?$/.test(attr)) throw new Error("not a section attribute");
  let out = "";
  let last = 0;
  for (const s of scan(html).sections) {
    out += `${html.slice(last, s.at)} ${attr}="${s.anchor}"`;
    last = s.at;
  }
  return out + html.slice(last);
}

/** One section by its anchor, with its text: a table's rows as `a | b`, a chart's labels. */
export function readSection(
  html: string,
  anchor: string,
): { section: Section; text: string } | null {
  const { tokens, sections } = scan(html);
  const section = sections.find((s) => s.anchor === anchor);
  if (!section) return null;
  return { section, text: textOf(tokens, section.from, section.to) };
}

/**
 * The text of the HTML's characters `start` to `end`, read as a section's
 * text is: the tokens that start in the range, a text cut at either end. A
 * range begun inside a tag or a style gives none of it.
 */
export function rangeText(html: string, start: number, end: number): string {
  const inside: Token[] = [];
  for (const t of tokenize(html)) {
    if (t.stop <= start || t.pos >= end) continue;
    if (t.type === "text") {
      inside.push({ ...t, text: t.text.slice(Math.max(0, start - t.pos), end - t.pos) });
    } else if (t.pos >= start) inside.push(t);
  }
  return textOf(inside, 0, inside.length);
}
