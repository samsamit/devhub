// Images the user pastes or drops into the composer. The bytes live as files
// under `${DEV_HUB_HOME}/attachments` (not in SQLite); a user item refers to
// them by Attachment id, and sessions.attachment reads them back for display.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { safeFileName, VerbFailure, type Files } from "@dev-hub/core";

import { z } from "zod";
import {
  Attachment,
  FILE_MAX_BYTES,
  FILES_MAX_BYTES,
  FILES_PER_MESSAGE,
  IMAGE_MAX_BYTES,
  IMAGES_PER_MESSAGE,
  type SentFile,
} from "./chat.ts";

/** Where the copies go: the sessions feature's named copies (`ctx.files.copies`). */
type Copies = Files["copies"];

type MediaType = Attachment["mediaType"];

/** An image as the UI sends it with a message. */
export const NewAttachment = z.object({
  name: z.string().max(200).describe("File name; pasted images get a generated one."),
  mediaType: Attachment.shape.mediaType,
  data: z
    .string()
    .min(1)
    .max(Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 4)
    .describe("The image bytes, base64 (no data: prefix). At most 5 MB."),
});
export type NewAttachment = z.infer<typeof NewAttachment>;

/** A stored image, with its bytes (base64) for Claude. */
export type SavedImage = { attachment: Attachment; data: string };

const EXTENSIONS: Record<MediaType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** The image type the bytes say they are (the API rejects a mismatched media type). */
export function sniffImage(bytes: Uint8Array): MediaType | undefined {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return undefined;
}

export function defaultAttachmentsDir(): string {
  return join(process.env.DEV_HUB_HOME ?? join(homedir(), ".dev-hub"), "attachments");
}

const ID = /^[0-9a-f-]{36}$/;

export function createAttachments(dir: string) {
  const pathOf = (id: string, mediaType: MediaType) => join(dir, `${id}.${EXTENSIONS[mediaType]}`);

  return {
    /** Checks and stores a message's images; returns them with the bytes for Claude. */
    save(images: readonly NewAttachment[]): SavedImage[] {
      if (images.length > IMAGES_PER_MESSAGE) {
        throw new VerbFailure(`send at most ${IMAGES_PER_MESSAGE} images with one message`);
      }
      const checked = images.map((image) => {
        const bytes = Buffer.from(image.data, "base64");
        if (bytes.length === 0) throw new VerbFailure(`"${image.name}" is empty`);
        if (bytes.length > IMAGE_MAX_BYTES) {
          throw new VerbFailure(`"${image.name}" is larger than 5 MB`);
        }
        const mediaType = sniffImage(bytes);
        if (!mediaType) {
          throw new VerbFailure(`"${image.name}" is not a PNG, JPEG, GIF or WebP image`);
        }
        return { name: image.name || `image.${EXTENSIONS[mediaType]}`, mediaType, bytes };
      });
      if (checked.length > 0) mkdirSync(dir, { recursive: true });
      return checked.map(({ name, mediaType, bytes }) => {
        const id = randomUUID();
        writeFileSync(pathOf(id, mediaType), bytes);
        return { attachment: { id, name, mediaType }, data: bytes.toString("base64") };
      });
    },

    /** Deletes the stored images (of a removed session); missing files are fine. */
    remove(attachments: readonly Attachment[]): void {
      for (const { id, mediaType } of attachments) {
        if (ID.test(id)) rmSync(pathOf(id, mediaType), { force: true });
      }
    },

    /** The stored image as a data URL. */
    read(id: string): { mediaType: MediaType; dataUrl: string } {
      if (ID.test(id)) {
        for (const mediaType of Object.keys(EXTENSIONS) as MediaType[]) {
          let bytes: Buffer;
          try {
            bytes = readFileSync(pathOf(id, mediaType));
          } catch {
            continue;
          }
          return { mediaType, dataUrl: `data:${mediaType};base64,${bytes.toString("base64")}` };
        }
      }
      throw new VerbFailure(`there is no attachment with id "${id}"`);
    },
  };
}

export type Attachments = ReturnType<typeof createAttachments>;

// --- Other files: copies sent to Claude as paths (T-50) ----------------------

/** A file as the UI sends it with a message: its name and bytes, no path (a browser gives none). */
export const NewFile = z.object({
  name: z.string().max(255).describe("The file's name; dev-hub makes it safe."),
  data: z
    .string()
    .max(Math.ceil((FILE_MAX_BYTES * 4) / 3) + 4)
    .describe("The file's bytes, base64 (no data: prefix). At most 10 MB."),
});
export type NewFile = z.infer<typeof NewFile>;

/** A file checked and ready to copy. */
export type CheckedFile = { name: string; bytes: Buffer };

const MB = 1024 * 1024;

/**
 * Checks a message's files before anything changes: at most 10, none empty,
 * 10 MB each and 25 MB together. Throws a VerbFailure that names the file.
 */
export function checkFiles(files: readonly NewFile[]): CheckedFile[] {
  if (files.length > FILES_PER_MESSAGE) {
    throw new VerbFailure(`send at most ${FILES_PER_MESSAGE} files with one message`);
  }
  let total = 0;
  return files.map((file) => {
    const bytes = Buffer.from(file.data, "base64");
    const name = safeFileName(file.name);
    if (bytes.length === 0) throw new VerbFailure(`"${name}" is empty`);
    if (bytes.length > FILE_MAX_BYTES) {
      throw new VerbFailure(`"${name}" is larger than ${FILE_MAX_BYTES / MB} MB`);
    }
    total += bytes.length;
    if (total > FILES_MAX_BYTES) {
      throw new VerbFailure(`a message's files may be ${FILES_MAX_BYTES / MB} MB together`);
    }
    return { name, bytes };
  });
}

/**
 * Copies checked files into the owner's folder of named copies, all or none: a
 * failed write removes the copies already made.
 */
export async function copyFiles(
  files: Copies | undefined,
  owner: string,
  checked: readonly CheckedFile[],
): Promise<SentFile[]> {
  if (checked.length === 0) return [];
  if (!files) throw new VerbFailure("this dev-hub keeps no files; send the text alone");
  const sent: SentFile[] = [];
  try {
    for (const { name, bytes } of checked) {
      const stored = await files.put(owner, name, bytes, { maxBytes: FILE_MAX_BYTES });
      sent.push({ name: stored.name, path: stored.path, size: stored.size });
    }
  } catch (error) {
    await Promise.all(sent.map((f) => files.remove(owner, f.name)));
    throw error;
  }
  return sent;
}

const sizeText = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < MB
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / MB).toFixed(1)} MB`;

/** The message as Claude gets it: the text, then the copies' paths (never their content). */
export function withFiles(text: string, sent: readonly SentFile[]): string {
  if (sent.length === 0) return text;
  const lines = sent.map((f) => `- ${f.path} (${sizeText(f.size)})`);
  const block = [
    "Attached files (copies dev-hub saved of what the user attached; read them with your tools when you need them):",
    ...lines,
  ].join("\n");
  return text ? `${text}\n\n${block}` : block;
}
