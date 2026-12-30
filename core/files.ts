// Core's file store (docs/specs/files.md): files a feature keeps for one of its
// own items (a page's video), as `ctx.files`, kept to the feature it was handed
// to as `ctx.secrets` is. Each file's bytes live at `<root>/<feature>/<owner>/<id>`,
// named by a random id; `hub_files` holds its name, type and size. A name is
// never a path, so names differing only in case (macOS) or form never share a
// file. Core's route `GET /api/files/:id` (server.ts) serves the images and
// videos among them by that id.
//
// - The root is handed in: `app/` opens the store on `$DEV_HUB_HOME/files`,
//   tests on a temp folder; core never finds a folder of its own, so `check`
//   only ever deletes inside a root it was given.
// - The type is read from the bytes (`sniffMedia`), never from a name.
// - A write goes to a temp file in the same folder (`wx`, 0600), is renamed to
//   its new id, and the row is committed; only then does a replaced id's file
//   go. An id's bytes never change, and a reader never sees half a file.
// - Named copies (`copies`, T-50): a copy an agent reads by path, at
//   `<root>/_copies/<feature>/<owner>/<name>`; no table, never checked, never served.

import { randomUUID } from "node:crypto";
import { constants, mkdirSync } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { FILE_MAX_BYTES, FILES_MAX_BYTES, FILES_PER_MESSAGE, type NewFile } from "./attachments.ts";
import { coreTables } from "./tables.ts";
import type { DatabaseSync } from "./storage.ts";
import { VerbFailure } from "./verbs.ts";

/** The image and video types dev-hub shows, as `sniffMedia` reads them. */
export const MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "video/mp4",
  "video/webm",
] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

/** What a stored file's type is when it isn't one of `MEDIA_TYPES`. */
export const OTHER_TYPE = "application/octet-stream";

/**
 * ISO media brands that aren't a video a browser plays: QuickTime (Firefox
 * can't), HEIF and AVIF stills, and audio.
 */
const NOT_VIDEO_BRANDS = new Set([
  "qt  ",
  "heic",
  "heix",
  "hevc",
  "mif1",
  "msf1",
  "avif",
  "avis",
  "M4A ",
  "M4B ",
  "M4P ",
]);

/** How many first bytes `sniffMedia` needs. */
const SNIFF_BYTES = 64;

/**
 * The image or video type the bytes are, or null: PNG, JPEG, GIF, WebP, an
 * ISO media file (`ftyp`, but not QuickTime's `qt  `, which Firefox can't
 * play) and WebM (EBML whose doctype is `webm`, not other Matroska).
 */
export function sniffMedia(bytes: Uint8Array): MediaType | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (ascii(0, 4) === "GIF8") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp") return NOT_VIDEO_BRANDS.has(ascii(8, 12)) ? null : "video/mp4";
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) {
    // The DocType element (0x42 0x82) is in the EBML header, within the first bytes.
    for (let i = 4; i < Math.min(bytes.length, SNIFF_BYTES) - 2; i++) {
      if (bytes[i] === 0x42 && bytes[i + 1] === 0x82) {
        const size = (bytes[i + 2] ?? 0) & 0x7f;
        return ascii(i + 3, i + 3 + size) === "webm" ? "video/webm" : null;
      }
    }
  }
  return null;
}

/** Longest stored name, in characters. */
export const NAME_MAX = 120;

/**
 * A file name that is safe to keep and readable: its base name only (either
 * separator), control characters replaced by `_`, no leading dots, at most
 * 120 characters (the extension kept), else `file`.
 */
export function safeFileName(name: string): string {
  const base = basename(name.replaceAll("\\", "/"));
  // oxlint-disable-next-line no-control-regex -- control characters are what this replaces
  const clean = base.replace(/[\u0000-\u001f\u007f/]/g, "_").replace(/^\.+/, "");
  if (clean === "") return "file";
  if (clean.length <= NAME_MAX) return clean;
  const dot = clean.lastIndexOf(".");
  const ext = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : "";
  // By code point, so a character outside the BMP isn't cut in half.
  const head = Array.from(clean.slice(0, dot > 0 && ext ? dot : clean.length));
  let out = "";
  for (const ch of head) {
    if (out.length + ch.length + ext.length > NAME_MAX) break;
    out += ch;
  }
  return out + ext;
}

/** A file a message carries, checked and ready to keep (`checkFiles`). */
export type CheckedFile = { name: string; bytes: Buffer };

/**
 * Checks a message's files (docs/specs/chat-attachments.md) before anything
 * changes: at most 10, none empty, 10 MB each and 25 MB together. Throws a
 * VerbFailure that names the file.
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
      throw new VerbFailure(`"${name}" is larger than ${FILE_MAX_BYTES / MIB} MB`);
    }
    total += bytes.length;
    if (total > FILES_MAX_BYTES) {
      throw new VerbFailure(`a message's files may be ${FILES_MAX_BYTES / MIB} MB together`);
    }
    return { name, bytes };
  });
}

const MIB = 1024 * 1024;

/** A file in the store. */
export type StoredFile = {
  /** Random; the file's address (`/api/files/<id>`). A replaced name gets a new one. */
  id: string;
  name: string;
  /** One of `MEDIA_TYPES`, else `OTHER_TYPE`. */
  type: string;
  size: number;
  createdAt: string;
};

/** A named copy an agent reads by path (`Files.copies`). */
export type CopiedFile = {
  /** Its name in the owner's folder: made safe, numbered when taken (`notes-2.md`). */
  name: string;
  /** Its absolute path, as an agent gets it. */
  path: string;
  size: number;
};

/** A feature's own files, as `ctx.files`. */
export type Files = {
  /**
   * Copies the bytes, or the regular file at `path`, to `name` under `owner`
   * (one of the feature's items), replacing a file of that name. Refused
   * (VerbFailure) when empty, past `maxBytes`, or with `mediaOnly` not an
   * image or video. The caller decides which paths it may read.
   */
  put: (
    owner: string,
    name: string,
    from: { path: string } | { bytes: Uint8Array },
    options: { maxBytes: number; mediaOnly?: boolean },
  ) => Promise<StoredFile>;
  /** The owner's files, the oldest first. */
  list: (owner: string) => StoredFile[];
  /** A file's bytes, by its name under `owner`. Refused (VerbFailure) when it isn't there. */
  read: (owner: string, name: string) => Promise<Buffer>;
  /** Removes one file; nothing when it isn't there. */
  remove: (owner: string, name: string) => Promise<void>;
  /** Removes all the owner's files. */
  removeOwner: (owner: string) => Promise<void>;
  /**
   * Named copies an agent reads by path (T-50, docs/specs/chat-attachments.md),
   * apart from the files above: `<root>/_copies/<feature>/<owner>/<name>`.
   * The name keeps its extension (Claude Code picks its reader by it), so a
   * copy's path is readable. No table: the folder is the truth. An agent may
   * write into the folder it was handed, so `check` never goes there and
   * nothing in it is ever served.
   */
  copies: {
    /** The owner's folder, absolute; created (an agent's readable directory). */
    folder: (owner: string) => string;
    /**
     * Writes a new copy under a safe name not yet taken (`wx`, 0600: never
     * through an existing entry or link, never executable). Refused
     * (VerbFailure) when empty or past `maxBytes`.
     */
    put: (
      owner: string,
      name: string,
      bytes: Uint8Array,
      options: { maxBytes: number },
    ) => Promise<CopiedFile>;
    /** Removes one copy by the name `put` gave; nothing when it isn't there. */
    remove: (owner: string, name: string) => Promise<void>;
    /** Removes the owner's folder and every copy in it. */
    removeOwner: (owner: string) => Promise<void>;
    /**
     * Removes the feature's copies last written more than `olderThanMs` ago,
     * then the owners' folders left empty. Goes only into real folders and
     * removes only regular files, never through a link.
     */
    sweep: (olderThanMs: number) => Promise<void>;
  };
};

/** The hub's store (on the registry); core hands each feature its part. */
export type FileStore = {
  /** The feature's own files. */
  of: (feature: string) => Files;
  /** An image or video to serve, by id: its path, type, size and feature. */
  served: (id: string) => { path: string; type: MediaType; size: number; feature: string } | null;
  /** Removes files without a row (a write cut off) and rows without a file. */
  check: () => Promise<void>;
};

const OWNER = /^[\w-]{1,80}$/;
const FEATURE = /^[a-z][a-z0-9-]*$/;
const ID = /^[0-9a-f-]{36}$/;
const TEMP = ".tmp-";
/** Where named copies go: not a feature's name, so `check` never goes in. */
const COPIES = "_copies";

/** `notes.md`, `notes-2.md`, `notes-3.md`, … */
function numbered(name: string, n: number): string {
  if (n === 1) return name;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`;
}

type Row = {
  id: string;
  feature: string;
  owner: string;
  name: string;
  type: string;
  size: number;
  created_at: string;
};

const fileOf = (r: Row): StoredFile => ({
  id: r.id,
  name: r.name,
  type: r.type,
  size: r.size,
  createdAt: r.created_at,
});

const isMedia = (type: string): type is MediaType =>
  (MEDIA_TYPES as readonly string[]).includes(type);

const megabytes = (n: number) => `${Math.round(n / 1_000_000)} MB`;

export function createFileStore(deps: {
  root: string;
  db: DatabaseSync;
  now?: () => Date;
}): FileStore {
  const { root } = deps;
  const db = coreTables(deps.db);
  const now = deps.now ?? (() => new Date());

  const ownerDir = (feature: string, owner: string) => {
    if (!OWNER.test(owner))
      throw new Error(`"${owner}" isn't a file owner (letters, digits, - and _)`);
    return join(root, feature, owner);
  };

  /** Copies into the open temp file; returns its size. Stops past `max`. */
  async function copyInto(
    temp: FileHandle,
    from: { path: string } | { bytes: Uint8Array },
    max: number,
    shown: string,
  ): Promise<number> {
    const tooLarge = () => new VerbFailure(`"${shown}" is larger than ${megabytes(max)}`);
    if ("bytes" in from) {
      if (from.bytes.length > max) throw tooLarge();
      await temp.write(from.bytes);
      return from.bytes.length;
    }
    let source: FileHandle;
    try {
      // O_NONBLOCK: a FIFO would otherwise block the open until someone writes to it.
      source = await open(
        from.path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new VerbFailure(
        code === "ENOENT"
          ? `there is no file at ${from.path}`
          : `can't read ${from.path} (${code})`,
      );
    }
    try {
      const stat = await source.stat();
      if (!stat.isFile()) throw new VerbFailure(`${from.path} isn't a regular file`);
      if (stat.size > max) throw tooLarge();
      let size = 0;
      // The file may grow while it is read: count, and stop past the cap.
      for await (const chunk of source.createReadStream({ autoClose: false })) {
        size += (chunk as Buffer).length;
        if (size > max) throw tooLarge();
        await temp.write(chunk as Buffer);
      }
      return size;
    } finally {
      await source.close();
    }
  }

  async function firstBytes(path: string): Promise<Uint8Array> {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(SNIFF_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, SNIFF_BYTES, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  /** Where an id's bytes are: named by the id, so a name (any case, any form) never shares a file. */
  const pathOf = (r: Pick<Row, "feature" | "owner" | "id">) => join(root, r.feature, r.owner, r.id);

  const copiesOf = (feature: string): Files["copies"] => {
    const dirOf = (owner: string) => {
      if (!OWNER.test(owner))
        throw new Error(`"${owner}" isn't a file owner (letters, digits, - and _)`);
      return join(root, COPIES, feature, owner);
    };
    return {
      folder(owner) {
        const dir = dirOf(owner);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        return dir;
      },
      async put(owner, given, bytes, { maxBytes }) {
        const dir = dirOf(owner);
        const name = safeFileName(given);
        if (bytes.length === 0) throw new VerbFailure(`"${name}" is empty`);
        if (bytes.length > maxBytes) {
          throw new VerbFailure(`"${name}" is larger than ${megabytes(maxBytes)}`);
        }
        await mkdir(dir, { recursive: true, mode: 0o700 });
        for (let n = 1; ; n++) {
          const candidate = numbered(name, n);
          const path = join(dir, candidate);
          const write = () => writeFile(path, bytes, { flag: "wx", mode: 0o600 });
          try {
            await write().catch(async (error: NodeJS.ErrnoException) => {
              // A sweep removed the empty folder between the mkdir and the write: once more.
              if (error.code !== "ENOENT") throw error;
              await mkdir(dir, { recursive: true, mode: 0o700 });
              await write();
            });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST" && n < 1000) continue;
            throw error;
          }
          return { name: candidate, path, size: bytes.length };
        }
      },
      async remove(owner, name) {
        // A name `put` gave: one part, never `.` or `..`.
        if (!name || name === "." || name === ".." || /[/\\\0]/.test(name)) return;
        await rm(join(dirOf(owner), name), { force: true });
      },
      async removeOwner(owner) {
        await rm(dirOf(owner), { recursive: true, force: true });
      },
      async sweep(olderThanMs) {
        const home = join(root, COPIES, feature);
        const before = now().getTime() - olderThanMs;
        const owners = await readdir(home).catch(() => [] as string[]);
        for (const owner of owners.filter((o) => OWNER.test(o))) {
          const dir = join(home, owner);
          if (!(await lstat(dir).catch(() => null))?.isDirectory()) continue;
          for (const name of await readdir(dir).catch(() => [] as string[])) {
            const path = join(dir, name);
            const stat = await lstat(path).catch(() => null);
            // One entry that can't go (an agent changed its mode) doesn't stop the rest.
            if (stat?.isFile() && stat.mtimeMs < before)
              await rm(path, { force: true }).catch(() => {});
          }
          // Only an empty folder older than the cut-off goes: one a launch just made (to hand
          // Claude) stays, and a copy written meanwhile keeps any.
          const folder = await lstat(dir).catch(() => null);
          if (folder && folder.mtimeMs < before) await rmdir(dir).catch(() => {});
        }
      },
    };
  };

  const of = (feature: string): Files => {
    if (!FEATURE.test(feature)) throw new Error(`"${feature}" isn't a feature's name`);
    return {
      async put(owner, given, from, { maxBytes, mediaOnly = false }) {
        const dir = ownerDir(feature, owner);
        const name = safeFileName(given);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const tempPath = join(dir, `${TEMP}${randomUUID()}`);
        const temp = await open(tempPath, "wx", 0o600);
        const row: Row = {
          id: randomUUID(),
          feature,
          owner,
          name,
          type: OTHER_TYPE,
          size: 0,
          created_at: now().toISOString(),
        };
        try {
          try {
            row.size = await copyInto(temp, from, maxBytes, name);
          } finally {
            await temp.close();
          }
          if (row.size === 0) throw new VerbFailure(`"${name}" is empty`);
          const media = sniffMedia(await firstBytes(tempPath));
          if (mediaOnly && !media) {
            throw new VerbFailure(
              `"${name}" isn't a PNG, JPEG, GIF or WebP image or an MP4 or WebM video`,
            );
          }
          row.type = media ?? OTHER_TYPE;
          // A new id's own path: nothing else is ever written there.
          await rename(tempPath, pathOf(row));
        } catch (error) {
          await rm(tempPath, { force: true });
          throw error;
        }
        let replaced: { id: string }[];
        try {
          db.exec("BEGIN");
          try {
            replaced = db
              .prepare(
                "DELETE FROM hub_files WHERE feature = ? AND owner = ? AND name = ? RETURNING id",
              )
              .all(feature, owner, name) as { id: string }[];
            db.prepare(
              `INSERT INTO hub_files (id, feature, owner, name, type, size, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            ).run(row.id, feature, owner, name, row.type, row.size, row.created_at);
            db.exec("COMMIT");
          } catch (error) {
            db.exec("ROLLBACK");
            throw error;
          }
        } catch (error) {
          await rm(pathOf(row), { force: true });
          throw error;
        }
        // Only after the commit: the replaced id's bytes go.
        for (const old of replaced)
          await rm(pathOf({ feature, owner, id: old.id }), { force: true });
        return fileOf(row);
      },
      list(owner) {
        ownerDir(feature, owner);
        return (
          db
            .prepare(
              `SELECT * FROM hub_files WHERE feature = ? AND owner = ? ORDER BY created_at, name`,
            )
            .all(feature, owner) as Row[]
        ).map(fileOf);
      },
      async read(owner, given) {
        ownerDir(feature, owner);
        const name = safeFileName(given);
        const r = db
          .prepare("SELECT * FROM hub_files WHERE feature = ? AND owner = ? AND name = ?")
          .get(feature, owner, name) as Row | undefined;
        const bytes = r && (await readFile(pathOf(r)).catch(() => undefined));
        if (!bytes) throw new VerbFailure(`"${name}" is gone`);
        return bytes;
      },
      async remove(owner, given) {
        ownerDir(feature, owner);
        const gone = db
          .prepare(
            "DELETE FROM hub_files WHERE feature = ? AND owner = ? AND name = ? RETURNING id",
          )
          .all(feature, owner, safeFileName(given)) as { id: string }[];
        for (const { id } of gone) await rm(pathOf({ feature, owner, id }), { force: true });
      },
      copies: copiesOf(feature),
      async removeOwner(owner) {
        const dir = ownerDir(feature, owner);
        const gone = db
          .prepare("DELETE FROM hub_files WHERE feature = ? AND owner = ? RETURNING id")
          .all(feature, owner) as { id: string }[];
        // Each id's own file, so a put landing meanwhile keeps its new one.
        for (const { id } of gone) await rm(pathOf({ feature, owner, id }), { force: true });
        await rmdir(dir).catch(() => {});
      },
    };
  };

  return {
    of,
    served(id) {
      if (!ID.test(id)) return null;
      const r = db.prepare("SELECT * FROM hub_files WHERE id = ?").get(id) as Row | undefined;
      if (!r || !isMedia(r.type)) return null;
      return { path: pathOf(r), type: r.type, size: r.size, feature: r.feature };
    },
    async check() {
      const known = new Set<string>();
      for (const r of db.prepare("SELECT * FROM hub_files").all() as Row[]) {
        const stat = await lstat(pathOf(r)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        if (stat?.isFile()) known.add(pathOf(r));
        else db.prepare("DELETE FROM hub_files WHERE id = ?").run(r.id);
      }
      const entries = async (dir: string) => readdir(dir).catch(() => [] as string[]);
      /** Only a real folder, never one through a link. */
      const isDir = async (path: string) => (await lstat(path).catch(() => null))?.isDirectory();
      for (const feature of await entries(root)) {
        // `_copies` (an agent's named copies, no rows) is never checked.
        if (feature === COPIES) continue;
        if (!FEATURE.test(feature) || !(await isDir(join(root, feature)))) continue;
        for (const owner of await entries(join(root, feature))) {
          const dir = join(root, feature, owner);
          if (!OWNER.test(owner) || !(await isDir(dir))) continue;
          for (const entry of await entries(dir)) {
            const path = join(dir, entry);
            if (!known.has(path)) await rm(path, { recursive: true, force: true });
          }
        }
      }
    },
  };
}
