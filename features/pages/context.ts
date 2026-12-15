// Pages' context providers (docs/specs/context-picker.md 4,
// page-context.md 3 and 4), read by core's hub.context:
// - `page`: a page as its text without markup (brief and full differ only in
//   where core cuts it), or for a chat it is linked to, what changed since that
//   chat last got it (`changes`).
// - `page-section`: one section of a page (`<page id>/<anchor>`).

import {
  BRIEF_MAX,
  FULL_MAX,
  type ContextChat,
  type ContextProvider,
  type ContextRef,
  type VerbContext,
} from "@dev-hub/core";
import type { Page } from "./contract.ts";
import { decodeEntities as decode, kindLabel, readSection } from "./sections.ts";
import { pagesStore } from "./store.ts";

/** An agent's HTML page as plain text: no scripts or styles, a line per block, `- ` per list item. */
export function pageText(html: string): string {
  return decode(
    html
      .replace(/<(script|style|template|svg)\b[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<(br|hr)\b[^>]*>/gi, "\n")
      .replace(
        /<\/?(p|div|h[1-6]|ul|ol|table|tr|section|article|header|footer|pre|blockquote)\b[^>]*>/gi,
        "\n",
      )
      .replace(/<\/t[dh]\s*>/gi, " | ")
      .replace(/<[^>]*>/g, ""),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();

/** The most changed lines a Changes item lists. */
export const CHANGES_MAX = 80;

/**
 * The lines removed (`- `) and added (`+ `) between two texts, in order;
 * common lines at the start and end are left out, and so is the middle's
 * common part when it is small enough to compare line by line.
 */
export function lineDiff(before: string, after: string, max = CHANGES_MAX): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const out: string[] = [];
  if (x.length * y.length > 1_000_000) {
    out.push(...x.map((l) => `- ${l}`), ...y.map((l) => `+ ${l}`));
  } else {
    // Longest common subsequence, then walk it.
    const lcs = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        lcs[i]![j] =
          x[i] === y[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        i++;
        j++;
      } else if (i < x.length && (j === y.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
        out.push(`- ${x[i++]}`);
      } else {
        out.push(`+ ${y[j++]}`);
      }
    }
  }
  if (out.length <= max) return out;
  return [
    ...out.slice(0, max),
    `…(${out.length - max} more changed lines; read it with pages.get)`,
  ];
}

const header = (page: Page) => {
  const ticket = page.ticket ? `, ticket ${oneLine(page.ticket.key)}` : "";
  return `Page ${JSON.stringify(oneLine(page.title))} (revision ${page.revision}${ticket})`;
};

const linkedNote = (page: Page) =>
  `This page is linked to this chat: it goes with every message the person sends here. ` +
  `Read it with pages.get { projectId: "${page.projectId}", id: "${page.id}" } and change it ` +
  `with pages.update.`;

/** What a linked chat gets in Changes: the page the first time, then what changed since. */
function changes(page: Page, text: string, sent: { revision: number | null; text: string | null }) {
  if (sent.revision === null || sent.text === null) {
    return `First time in this chat; its text:\n\n${text}`;
  }
  if (sent.text === text) {
    return sent.revision === page.revision
      ? `Unchanged since revision ${sent.revision}, which this chat last got.`
      : `Its text is unchanged since revision ${sent.revision}, which this chat last got.`;
  }
  return (
    `Changed since revision ${sent.revision}, which this chat last got ` +
    `(- removed, + added lines of its text):\n\n${lineDiff(sent.text, text).join("\n")}`
  );
}

function readPage(ref: ContextRef, ctx: VerbContext): Page | undefined {
  return ref.params.project ? pagesStore(ctx.db).get(ref.params.project, ref.target) : undefined;
}

export const pageContext: ContextProvider = {
  kind: "page",
  read: async (ref, mode, ctx) => {
    const page = readPage(ref, ctx);
    if (!page) return null;
    const store = pagesStore(ctx.db);
    const text = pageText(page.html);
    const chat: ContextChat | undefined = ref.chat;
    const sent = chat ? store.sent(page.id, chat) : undefined;
    // What a linked chat got goes on record only when the block goes with a message,
    // and only as far as core lets it go (a brief is cut at BRIEF_MAX): a later diff
    // then shows the rest as new.
    if (chat && sent && ref.sending) {
      const whole = mode === "changes" && sent.text !== null;
      const got = whole ? text : text.slice(0, mode === "full" ? FULL_MAX : BRIEF_MAX);
      store.recordSent(page.id, chat, page.revision, got);
    }
    // Changes is a linked chat's; anywhere else it is the brief.
    const body = mode === "changes" && sent ? changes(page, text, sent) : text;
    return {
      title: page.title,
      text: `${header(page)}\n${sent ? `${linkedNote(page)}\n` : ""}\n${body}`,
    };
  },
};

export const pageSectionContext: ContextProvider = {
  kind: "page-section",
  read: async ({ target, params }, _mode, ctx) => {
    const slash = target.lastIndexOf("/");
    if (slash <= 0 || !params.project) return null;
    const page = pagesStore(ctx.db).get(params.project, target.slice(0, slash));
    const found = page && readSection(page.html, target.slice(slash + 1));
    if (!page || !found) return null;
    const { section, text } = found;
    return {
      title: `${oneLine(page.title)} › ${section.title}`,
      text:
        `Section ${JSON.stringify(section.title)} (${kindLabel(section.kind)}, anchor ` +
        `${section.anchor}) of page ${JSON.stringify(oneLine(page.title))}, revision ` +
        `${page.revision} (pages.get { projectId: "${page.projectId}", id: "${page.id}" }).` +
        `\n\n${text}`,
    };
  },
};
