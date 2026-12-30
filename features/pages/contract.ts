// What pages' verbs and events carry (docs/specs/pages.md 3), shared by the
// server and the browser.

import { z } from "zod";

/** Longest page, in characters of HTML. */
export const HTML_MAX = 500_000;
/**
 * Most of a page's HTML one read gives an agent, in characters (T-119): a
 * longer page gives agents its outline, a longer part is cut. Well under what
 * an agent's tool output holds (some 55,000 characters, the HTML escaped).
 */
export const READ_MAX = 40_000;
/** Most an outline's sections take, in characters of JSON (some 100 to 300 a section). */
export const OUTLINE_CHARS = 20_000;
/** Most matches a search inside a page gives. */
export const FIND_MAX = 20;
/** Characters of context a match gives on each side. */
export const FIND_CONTEXT = 120;
/** Longest title, in characters. */
export const TITLE_MAX = 200;

export const projectId = z.string().min(1).describe("The project (an id from projects.list).");
export const pageId = z
  .string()
  .min(1)
  .describe("The page's id, as pages.create or pages.list gave it.");

export const TicketLink = z
  .object({
    id: z.string().describe("The ticket's id."),
    key: z.string().describe("Its key in the project, e.g. T-12."),
  })
  .nullable()
  .describe("The ticket the page is linked to, or null.");

export const Chat = z
  .object({
    kind: z.enum(["session", "room"]).describe("A session or a room."),
    id: z.string().min(1).describe("The session's or room's id."),
  })
  .describe("A chat: a session or a room.");
export type Chat = z.infer<typeof Chat>;

/** Largest file a page takes, in bytes (T-98). */
export const FILE_MAX = 50_000_000;
/** Most a page's files take together, in bytes. */
export const PAGE_FILES_MAX = 200_000_000;
/** How long a file the HTML doesn't use is kept after its attach, in ms. */
export const UNUSED_KEPT_MS = 24 * 3600_000;

export const PageFile = z
  .object({
    name: z.string().describe("Its name on the page: the HTML refers to it as files/<name>."),
    type: z.string().describe("Its type, read from its bytes: image/png, video/webm, …"),
    size: z.number().int().describe("Its size in bytes."),
    url: z.string().describe("Where dev-hub serves it: /api/files/<id>."),
    attachedAt: z.string().describe("When it was attached, ISO 8601."),
    used: z
      .boolean()
      .describe(
        "Whether the page's HTML refers to it. One unused 24 hours after its attach goes at the " +
          "next save.",
      ),
  })
  .describe("A video or image stored with the page.");
export type PageFile = z.infer<typeof PageFile>;

const pageFields = {
  id: pageId,
  projectId,
  title: z.string().describe("The page's title, one line."),
  revision: z
    .number()
    .int()
    .describe("How many times the page was saved: 1 after pages.create, one more for each change."),
  ticket: TicketLink,
  chats: z
    .array(Chat)
    .describe(
      "The sessions and rooms the page is linked to, in the order linked: it goes with every " +
        "message the user sends there.",
    ),
  createdBy: z
    .string()
    .nullable()
    .describe("The dev-hub session that wrote it, or null (the person, the CLI)."),
  updatedBy: z
    .string()
    .nullable()
    .describe("The dev-hub session that changed it last, or null (the person, the CLI)."),
  files: z
    .array(PageFile)
    .describe("The videos and images stored with the page (pages.attach), the oldest first."),
  createdAt: z.string().describe("When it was written, ISO 8601."),
  updatedAt: z.string().describe("When it last changed, ISO 8601."),
};

export const Page = z
  .object({
    ...pageFields,
    html: z
      .string()
      .describe("The page's HTML: a body fragment, shown with dev-hub's base (pages.guide)."),
  })
  .describe("A page an agent wrote.");
export type Page = z.infer<typeof Page>;

export const PageSummary = z
  .object({ ...pageFields, size: z.number().int().describe("The HTML's length in characters.") })
  .describe("A page without its HTML.");
export type PageSummary = z.infer<typeof PageSummary>;

export const summaryOf = ({ html, ...rest }: Page): PageSummary => ({ ...rest, size: html.length });

export const OutlineEntry = z
  .object({
    anchor: z.string().describe("The section's anchor: read it with pages.get { section }."),
    kind: z
      .enum(["section", "figure", "table", "chart", "card", "callout"])
      .describe("An h2 section (to the next h1 or h2), a figure, table, chart, card or callout."),
    title: z.string().describe("Its title, one line."),
    from: z.number().int().describe("Where it starts in the HTML, in characters."),
    to: z.number().int().describe("Where it ends (not included)."),
    chars: z.number().int().describe("Its size in characters of HTML: to - from."),
    in: z
      .string()
      .optional()
      .describe("The anchor of the section it is inside, when it is inside one."),
  })
  .describe("One section of a page, as the outline lists it.");
export type OutlineEntry = z.infer<typeof OutlineEntry>;

export const Outline = z
  .object({
    sections: z.array(OutlineEntry).describe("The page's sections in document order."),
    more: z
      .number()
      .int()
      .optional()
      .describe(
        "How many sections were left out to keep the outline short: first those inside " +
          "another (a section's own outline: outline: true with its from and to), then the " +
          "last ones (see next).",
      ),
    next: z
      .number()
      .int()
      .optional()
      .describe("Where the first section left out at the end starts: outline: true, from: next."),
  })
  .describe("A page's sections with their places in the HTML, to read it in parts.");
export type Outline = z.infer<typeof Outline>;

export const Part = z
  .object({
    section: z.string().optional().describe("The section read, by its anchor."),
    from: z.number().int().describe("Where the part starts in the HTML, in characters."),
    to: z.number().int().describe("Where it ends (not included)."),
    text: z.boolean().describe("true: `content` is the part's text without markup."),
    content: z
      .string()
      .describe("The HTML from `from` to `to` exactly as stored, or its text when `text`."),
    next: z
      .number()
      .int()
      .optional()
      .describe(
        "When the part asked for was longer than one read: where the rest starts; read on with " +
          "from: next.",
      ),
    end: z.number().int().optional().describe("With `next`: where the part asked for ends."),
  })
  .describe("Part of a page's HTML, or its text.");
export type Part = z.infer<typeof Part>;

export const Match = z
  .object({
    at: z.number().int().describe("Where the match starts in the HTML, in characters."),
    section: z
      .string()
      .nullable()
      .describe("The innermost section it is in, by anchor; null outside every section."),
    context: z.string().describe("The HTML around it, as stored."),
  })
  .describe("One place a text is in a page.");
export type Match = z.infer<typeof Match>;

export type PagesEvent =
  | { type: "pages.saved"; page: Page }
  | { type: "pages.removed"; projectId: string; id: string };
