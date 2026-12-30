// What the person attaches in a composer (docs/specs/chat-attachments.md):
// images, inline, and any other file, as a copy whose path Claude gets.
// Paste, drop (from the page or the file browser) and the picker all land in
// `add`, which sorts them against the message's limits (`sortAttachments`)
// and says why for what it leaves out. The drafts stay with the chat while
// its view is gone (T-64). Every composer uses it: a session's, a room's.
// `AttachedDrafts` and `AttachButton` (core/ui) draw it.

import { useState, type ClipboardEvent, type DragEvent } from "react";
import { base64Of, sortAttachments, type NewFile, type NewImage } from "../attachments.ts";
import { useKeptState } from "./chat-drafts.ts";

/** An image in the composer: what goes out, plus its preview. */
export type DraftImage = NewImage & { key: string; dataUrl: string };
/** Another file in the composer: what goes out, plus its size and type for the chip. */
export type DraftFile = NewFile & { key: string; size: number; type: string };

const noImages: DraftImage[] = [];
const noFiles: DraftFile[] = [];
let draftKeys = 0;

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("couldn't read the file"));
    reader.readAsDataURL(file);
  });
}

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

export type Attachments = ReturnType<typeof useAttachments>;

/**
 * A composer's attachments. `keep` is the chat's key (`chatKey`), so the
 * drafts outlive the view; `images` and `files` say what the chat takes;
 * while `disabled`, a drop is ignored.
 */
export function useAttachments(options: {
  keep: string | undefined;
  images: boolean;
  files: boolean;
  disabled?: boolean;
}) {
  const { keep, disabled = false } = options;
  const allow = { images: options.images, files: options.files };
  const attachable = allow.images || allow.files;
  const [images, setImages] = useKeptState<DraftImage[]>(keep, "images", noImages);
  const [files, setFiles] = useKeptState<DraftFile[]>(keep, "files", noFiles);
  const [problems, setProblems] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);

  const add = async (list: File[]) => {
    if (!attachable || list.length === 0) return;
    const sorted = sortAttachments(
      {
        images: images.length,
        files: files.length,
        fileBytes: files.reduce((sum, f) => sum + f.size, 0),
      },
      list,
      allow,
    );
    setProblems(sorted.problems);
    const read = async <T>(file: File, make: (dataUrl: string) => T): Promise<T | null> => {
      try {
        return make(await readDataUrl(file));
      } catch {
        setProblems((had) => [...had, `Couldn't read ${file.name || "that file"}.`]);
        return null;
      }
    };
    const [newImages, newFiles] = await Promise.all([
      Promise.all(
        sorted.images.map((file) =>
          read(file, (dataUrl): DraftImage => {
            const ext = file.type.split("/")[1] ?? "png";
            return {
              key: `draft-${++draftKeys}`,
              name: file.name || `pasted-${draftKeys}.${ext}`,
              mediaType: file.type as NewImage["mediaType"],
              data: base64Of(dataUrl),
              dataUrl,
            };
          }),
        ),
      ),
      Promise.all(
        sorted.files.map((file) =>
          read(file, (dataUrl): DraftFile => ({
            key: `draft-${++draftKeys}`,
            name: file.name || `pasted-${draftKeys}`,
            size: file.size,
            type: file.type,
            data: base64Of(dataUrl),
          })),
        ),
      ),
    ]);
    const okImages = newImages.filter((d): d is DraftImage => d !== null);
    const okFiles = newFiles.filter((d): d is DraftFile => d !== null);
    if (okImages.length > 0) setImages((had) => [...had, ...okImages]);
    if (okFiles.length > 0) setFiles((had) => [...had, ...okFiles]);
  };

  return {
    attachable,
    allow,
    images,
    files,
    problems,
    dragging,
    /** How many images and files the message carries. */
    count: images.length + files.length,
    add,
    removeImage: (key: string) => setImages((had) => had.filter((x) => x.key !== key)),
    removeFile: (key: string) => setFiles((had) => had.filter((x) => x.key !== key)),
    /**
     * Empties the composer for a send: what goes out, and `restore`, which
     * puts the drafts back ahead of anything added since (a failed send).
     */
    take: () => {
      const sentImages = images;
      const sentFiles = files;
      setImages([]);
      setFiles([]);
      setProblems([]);
      return {
        images: sentImages.map(({ name, mediaType, data }) => ({ name, mediaType, data })),
        files: sentFiles.map(({ name, data }) => ({ name, data })),
        restore: () => {
          setImages((now) => [...sentImages, ...now]);
          setFiles((now) => [...sentFiles, ...now]);
        },
      };
    },
    /** The text box's paste: files on the clipboard (a screenshot, files copied in the file browser). */
    onPaste: (event: ClipboardEvent<HTMLElement>) => {
      const pasted = [...event.clipboardData.files].filter(
        (f) => allow.files || f.type.startsWith("image/"),
      );
      if (!attachable || pasted.length === 0) return;
      event.preventDefault();
      void add(pasted);
    },
    /** The drop target's handlers: files dragged from the page or the file browser. */
    dropTarget: {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!attachable || disabled || !hasFiles(event)) return;
        event.preventDefault();
        setDragging(true);
      },
      onDragLeave: () => {
        setDragging(false);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        setDragging(false);
        if (!attachable || disabled || !hasFiles(event)) return;
        event.preventDefault();
        void add([...event.dataTransfer.files]);
      },
    },
  };
}
