// The composer's pure logic: which menu the caret is in (/ or @), filtering
// commands, inserting a choice, checking pasted images, and which of the
// user's messages Claude hasn't read yet. No React here; composer.test.ts
// covers it.

import type { KeyHint } from "@dev-hub/core/client";
import {
  FILE_MAX_BYTES,
  FILES_MAX_BYTES,
  FILES_PER_MESSAGE,
  IMAGE_MAX_BYTES,
  IMAGE_TYPES,
  IMAGES_PER_MESSAGE,
  INTERRUPTED_PREFIX,
  type ChatItem,
} from "../chat.ts";

/** A / command or skill, as sessions.commands lists it. */
export type CommandOption = {
  name: string;
  description: string;
  argumentHint: string;
  builtin: boolean;
  /** Claude loads it by name anywhere in a message; else it runs only at the message's start. */
  skill: boolean;
};

/** A file or folder, as projects.files lists it. */
export type FileOption = { path: string; kind: "file" | "dir" };

/** The menu the caret is in: its kind, what is typed after the sign, and that range. */
export type Trigger = {
  kind: "command" | "mention";
  query: string;
  /** Index of the / or @. */
  start: number;
  /** End of the token under the caret (the query may stop at the caret before it). */
  end: number;
  /** Nothing but space before it: where Claude Code runs a command. */
  atStart: boolean;
};

const SPACE = /\s/;
/** What a command or skill name may hold so far, e.g. `code-review` or `plugin:skill`. */
const NAME_SO_FAR = /^[\p{L}\p{N}_:-]*$/u;

/**
 * The trigger at `caret`: a / or an @ at the start of a word (the message's
 * start, or after a space, tab or new line). A / stays one only while what
 * follows it can be a name, so paths such as /tmp/shots close it. Null elsewhere.
 */
export function activeTrigger(text: string, caret: number): Trigger | null {
  let start = caret;
  while (start > 0 && !SPACE.test(text[start - 1]!)) start--;
  const sign = text[start];
  if (sign !== "/" && sign !== "@") return null;
  let end = caret;
  while (end < text.length && !SPACE.test(text[end]!)) end++;
  const query = text.slice(start + 1, caret);
  const atStart = text.slice(0, start).trim() === "";
  if (sign === "/") {
    if (!NAME_SO_FAR.test(query)) return null;
    return { kind: "command", query, start, end, atStart };
  }
  if (query.startsWith('"')) return null;
  return { kind: "mention", query, start, end, atStart };
}

/**
 * Commands matching `query`, best first: name prefix, then name, then
 * description. Internal commands (named `__…`) never show. `skillsOnly`, for
 * a / past the message's start: there a command is plain text, while Claude
 * still loads a skill it names.
 */
export function filterCommands(
  commands: readonly CommandOption[],
  query: string,
  { skillsOnly = false, limit = 50 }: { skillsOnly?: boolean; limit?: number } = {},
): CommandOption[] {
  const q = query.toLowerCase();
  const ranked: { command: CommandOption; rank: number; index: number }[] = [];
  commands.forEach((command, index) => {
    if (command.name.startsWith("__") || (skillsOnly && !command.skill)) return;
    const name = command.name.toLowerCase();
    const rank = name.startsWith(q)
      ? 0
      : name.includes(q)
        ? 1
        : command.description.toLowerCase().includes(q)
          ? 2
          : -1;
    if (rank >= 0) ranked.push({ command, rank, index });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return ranked.slice(0, limit).map((r) => r.command);
}

/** How a choice is written into the message. A folder keeps the menu open for what's in it. */
export function completionText(trigger: Trigger, choice: CommandOption | FileOption): string {
  if ("name" in choice) return `/${choice.name} `;
  const path = SPACE.test(choice.path) ? `"${choice.path}"` : choice.path;
  return choice.kind === "dir" ? `@${path}` : `@${path} `;
}

/** The message with the trigger's token replaced, and where the caret goes. */
export function applyCompletion(
  text: string,
  trigger: Trigger,
  insert: string,
): { text: string; caret: number } {
  const before = text.slice(0, trigger.start);
  let after = text.slice(trigger.end);
  if (insert.endsWith(" ") && after.startsWith(" ")) after = after.slice(1);
  return { text: before + insert + after, caret: before.length + insert.length };
}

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

const MB = 1024 * 1024;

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

/** A size as the composer's chips show it: 812 B, 2.1 KB, 3.4 MB. */
export function fileSizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / MB).toFixed(1)} MB`;
}

/** A data URL's base64 part. */
export const base64Of = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(",") + 1);

const FROM_CLAUDE: ReadonlySet<ChatItem["kind"]> = new Set([
  "assistant",
  "thinking",
  "tool",
  "permission",
  "question",
]);

/**
 * The user's messages Claude hasn't read yet: sent while it worked on the
 * current turn, with nothing from Claude after them. Claude Code reads them
 * once the running tool calls finish.
 */
export function queuedUserIds(items: readonly ChatItem[], working: boolean): ReadonlySet<string> {
  const queued = new Set<string>();
  if (!working) return queued;
  // A turn ends with its result, or with the "Interrupted." notice; other
  // notices (rate limits, compaction) can come mid-turn.
  let turnStart = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (
      item.kind === "result" ||
      (item.kind === "system" && item.id.startsWith(INTERRUPTED_PREFIX))
    ) {
      turnStart = i + 1;
      break;
    }
  }
  let claudeSeen = false;
  let pending: string[] = [];
  for (const item of items.slice(turnStart)) {
    if (FROM_CLAUDE.has(item.kind)) {
      claudeSeen = true;
      pending = [];
    } else if (item.kind === "user" && claudeSeen) {
      pending.push(item.id);
    }
  }
  for (const id of pending) queued.add(id);
  return queued;
}

/**
 * Keys of the message box, for the shortcuts overlay. Shift+Tab cycles the
 * permission mode as in Claude Code, so leaving the box backward is Esc (to
 * the pane), then Shift+Tab.
 */
export const composerKeyHints: KeyHint[] = [
  { group: "Message box", title: "Send", shortcut: "enter" },
  { group: "Message box", title: "New line", shortcut: "shift+enter" },
  { group: "Message box", title: "Cycle permission mode", shortcut: "shift+tab" },
  { group: "Message box", title: "Leave the box (then Tab or Shift+Tab)", shortcut: "escape" },
];
