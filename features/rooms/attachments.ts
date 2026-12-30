// The images and files the person attaches to a room message (T-123,
// docs/specs/chat-attachments.md 3). rooms.post checks them all first, then
// keeps their bytes in the rooms feature's file store, owned by the message's
// id, so a message that waits (the usage limit) still has them when it goes
// out. Each delivery hands them to sessions.send as the session composer
// would: images inline, other files for the member's session to copy into
// its own folder. The room log shows the images from core's file route.

import { randomUUID } from "node:crypto";
import {
  checkFiles,
  NAME_MAX,
  safeFileName,
  sniffMedia,
  VerbFailure,
  type VerbContext,
} from "@dev-hub/core";
import {
  FILE_MAX_BYTES,
  IMAGE_MAX_BYTES,
  IMAGE_TYPES,
  IMAGES_PER_MESSAGE,
  type ImageType,
  type NewFile,
  type NewImage,
} from "@dev-hub/core/pure";
import type { Message, MessageAttachment } from "./contract.ts";

/**
 * A name not yet taken in the message: `notes.md`, then `notes-2.md`. Past the
 * store's name length the number goes in front (`2-notes…md`), where the
 * store's cut (`safeFileName`) keeps it, so a name never lands on another.
 */
function unique(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let candidate = name;
  for (let n = 2; taken.has(candidate); n++) {
    const end = `${stem}-${n}${ext}`;
    candidate = end.length <= NAME_MAX ? end : safeFileName(`${n}-${name}`);
  }
  taken.add(candidate);
  return candidate;
}

function checkImageBytes(images: readonly NewImage[]) {
  if (images.length > IMAGES_PER_MESSAGE) {
    throw new VerbFailure(`send at most ${IMAGES_PER_MESSAGE} images with one message`);
  }
  return images.map((image) => {
    const name = safeFileName(image.name || "image");
    const bytes = Buffer.from(image.data, "base64");
    if (bytes.length === 0) throw new VerbFailure(`"${name}" is empty`);
    if (bytes.length > IMAGE_MAX_BYTES) throw new VerbFailure(`"${name}" is larger than 5 MB`);
    const type = sniffMedia(bytes);
    if (!type || !(IMAGE_TYPES as readonly string[]).includes(type)) {
      throw new VerbFailure(`"${name}" is not a PNG, JPEG, GIF or WebP image`);
    }
    return { name, bytes };
  });
}

/**
 * Checks the person's images and files, then keeps them under a new message
 * id, all or none. Null when there are none.
 */
export async function keepAttachments(
  ctx: VerbContext,
  images: readonly NewImage[],
  files: readonly NewFile[],
): Promise<{ id: string; attachments: MessageAttachment[] } | null> {
  if (images.length === 0 && files.length === 0) return null;
  const checked = [
    ...checkImageBytes(images).map((f) => ({ ...f, kind: "image" as const })),
    ...checkFiles(files).map((f) => ({ ...f, kind: "file" as const })),
  ];
  const store = ctx.files;
  if (!store) throw new VerbFailure("this dev-hub keeps no files; send the text alone");
  const id = randomUUID();
  const taken = new Set<string>();
  const attachments: MessageAttachment[] = [];
  try {
    for (const { name, bytes, kind } of checked) {
      const stored = await store.put(
        id,
        unique(name, taken),
        { bytes },
        { maxBytes: FILE_MAX_BYTES },
      );
      attachments.push({
        id: stored.id,
        kind,
        name: stored.name,
        type: stored.type,
        size: stored.size,
      });
    }
  } catch (error) {
    await store.removeOwner(id).catch(() => {});
    throw error;
  }
  return { id, attachments };
}

/**
 * What a message's attachments go out as with sessions.send, read once for
 * all its recipients. Throws when the store or a file is gone.
 */
export async function outgoing(
  ctx: VerbContext,
  message: Message,
): Promise<{ attachments?: NewImage[]; files?: NewFile[] }> {
  const kept = message.attachments ?? [];
  if (kept.length === 0) return {};
  const store = ctx.files;
  if (!store) throw new VerbFailure("this dev-hub keeps no files");
  const read = await Promise.all(
    kept.map(async (a) => ({ a, data: (await store.read(message.id, a.name)).toString("base64") })),
  );
  const images = read
    .filter(({ a }) => a.kind === "image")
    .map(({ a, data }) => ({ name: a.name, mediaType: a.type as ImageType, data }));
  const files = read
    .filter(({ a }) => a.kind === "file")
    .map(({ a, data }) => ({ name: a.name, data }));
  return {
    ...(images.length > 0 ? { attachments: images } : {}),
    ...(files.length > 0 ? { files } : {}),
  };
}
