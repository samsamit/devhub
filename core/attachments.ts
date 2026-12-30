// What a chat message can carry besides its text (docs/specs/chat-attachments.md):
// images, inline as image blocks, and any other file, as a copy whose path
// Claude gets. The limits and the checks every composer and verb share
// (sessions and rooms). Pure: no Node modules, no React, so the browser's
// composers and the server's verbs both import it (through `core/pure.ts`).

import { z } from "zod";

/** The image types a message can carry (what the Messages API accepts). */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
/** Per image: the Messages API refuses base64 images over 5 MB. */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** Per message: enough for screenshots, few enough to keep a turn small. */
export const IMAGES_PER_MESSAGE = 10;
/** Per file the person attaches (any type, sent to Claude as a copy's path, not its content). */
export const FILE_MAX_BYTES = 10 * 1024 * 1024;
/** Every file of one message together. */
export const FILES_MAX_BYTES = 25 * 1024 * 1024;
export const FILES_PER_MESSAGE = 10;

const MB = 1024 * 1024;

/** An image as a composer sends it with a message. */
export const NewImage = z.object({
  name: z.string().max(200).describe("File name; pasted images get a generated one."),
  mediaType: z.enum(IMAGE_TYPES).describe("The image's media type."),
  data: z
    .string()
    .min(1)
    .max(Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 4)
    .describe("The image bytes, base64 (no data: prefix). At most 5 MB."),
});
export type NewImage = z.infer<typeof NewImage>;

/** Any other file as a composer sends it: its name and bytes, no path (a browser gives none). */
export const NewFile = z.object({
  name: z.string().max(255).describe("The file's name; dev-hub makes it safe."),
  data: z
    .string()
    .max(Math.ceil((FILE_MAX_BYTES * 4) / 3) + 4)
    .describe("The file's bytes, base64 (no data: prefix). At most 10 MB."),
});
export type NewFile = z.infer<typeof NewFile>;

/**
 * Which of the files can go along, given `already` images in the message:
 * PNG, JPEG, GIF or WebP, 5 MB each, 10 per message. Says why for the rest.
 */
export function checkImages<F extends { name: string; type: string; size: number }>(
  already: number,
  files: readonly F[],
): { accepted: F[]; problems: string[] } {
  const accepted: F[] = [];
  const problems: string[] = [];
  for (const file of files) {
    if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) {
      problems.push(`${file.name || "That file"} isn't a PNG, JPEG, GIF or WebP image.`);
    } else if (file.size > IMAGE_MAX_BYTES) {
      problems.push(`${file.name || "That image"} is larger than 5 MB.`);
    } else if (already + accepted.length >= IMAGES_PER_MESSAGE) {
      problems.push(`At most ${IMAGES_PER_MESSAGE} images go with one message.`);
      break;
    } else {
      accepted.push(file);
    }
  }
  return { accepted, problems };
}

/**
 * Sorts what the person attached into images (inline, as `checkImages`) and
 * other files (copies sent as paths: 10 MB each, 25 MB and 10 per message,
 * none empty). With files on, an image that can't go inline (too large, or
 * past the 10th) goes as a copy too; with files off, anything but an image
 * is refused as before. `already` counts what the message holds now. Says
 * why for the rest, and what to do instead.
 */
export function sortAttachments<F extends { name: string; type: string; size: number }>(
  already: { images: number; files: number; fileBytes: number },
  list: readonly F[],
  allow: { images: boolean; files: boolean },
): { images: F[]; files: F[]; problems: string[] } {
  const isImage = (f: F) => allow.images && (IMAGE_TYPES as readonly string[]).includes(f.type);
  const inline: F[] = [];
  const rest: F[] = [];
  for (const f of list) {
    const fits = f.size <= IMAGE_MAX_BYTES && already.images + inline.length < IMAGES_PER_MESSAGE;
    if (isImage(f) && (fits || !allow.files)) inline.push(f);
    else rest.push(f);
  }
  const images = checkImages(already.images, allow.files ? inline : [...inline, ...rest]);
  const files: F[] = [];
  const problems = [...images.problems];
  let bytes = already.fileBytes;
  const others = allow.files ? rest : [];
  for (const [index, file] of others.entries()) {
    const name = file.name || "That file";
    if (file.size === 0) problems.push(`${name} is empty or a folder.`);
    else if (file.size > FILE_MAX_BYTES) {
      problems.push(
        `${name} is larger than ${FILE_MAX_BYTES / MB} MB: put it in the project and mention it with @.`,
      );
    } else if (already.files + files.length >= FILES_PER_MESSAGE) {
      const left = others.length - index - 1;
      problems.push(
        `${name}${left > 0 ? ` and ${left} more` : ""} weren't added: at most ${FILES_PER_MESSAGE} files go with one message.`,
      );
      break;
    } else if (bytes + file.size > FILES_MAX_BYTES) {
      problems.push(
        `${name} would take this message's files over ${FILES_MAX_BYTES / MB} MB: send it with the next message.`,
      );
    } else {
      bytes += file.size;
      files.push(file);
    }
  }
  return { images: images.accepted, files, problems };
}

/** A size as chips show it: 812 B, 2.1 KB, 3.4 MB. */
export function fileSizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / MB).toFixed(1)} MB`;
}

/** A data URL's base64 part. */
export const base64Of = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(",") + 1);
