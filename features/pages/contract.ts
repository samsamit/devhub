// What pages' verbs and events carry (docs/specs/pages.md 3), shared by the
// server and the browser.

import { z } from "zod";

/** Longest page, in characters of HTML. */
export const HTML_MAX = 500_000;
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

export type PagesEvent =
  | { type: "pages.saved"; page: Page }
  | { type: "pages.removed"; projectId: string; id: string };
