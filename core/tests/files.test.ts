import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { createFileStore, safeFileName, sniffMedia, type Files, type FileStore } from "../files.ts";
import { z } from "zod";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  VerbFailure,
} from "../index.ts";

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p, "latin1")] : p)));

describe("sniffMedia", () => {
  it("reads the type from the bytes, never from a name", () => {
    expect(sniffMedia(bytes([0x89], "PNG\r\n"))).toBe("image/png");
    expect(sniffMedia(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMedia(bytes("GIF89a"))).toBe("image/gif");
    expect(sniffMedia(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "))).toBe("image/webp");
    expect(sniffMedia(bytes([0, 0, 0, 0x20], "ftypisom"))).toBe("video/mp4");
    const ebml = [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84];
    expect(sniffMedia(bytes(ebml, "webm"))).toBe("video/webm");
  });

  it("refuses what a browser can't show or shouldn't run", () => {
    // QuickTime's .mov, Matroska that isn't WebM, SVG, HTML, text.
    expect(sniffMedia(bytes([0, 0, 0, 0x14], "ftypqt  "))).toBeNull();
    expect(sniffMedia(bytes([0, 0, 0, 0x18], "ftypheic"))).toBeNull();
    expect(sniffMedia(bytes([0, 0, 0, 0x18], "ftypM4A "))).toBeNull();
    expect(sniffMedia(bytes([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x88], "matroska"))).toBeNull();
    expect(sniffMedia(bytes("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniffMedia(bytes("<!doctype html><script>"))).toBeNull();
    expect(sniffMedia(bytes(""))).toBeNull();
  });
});

describe("safeFileName", () => {
  it("keeps the base name, readable and harmless", () => {
    expect(safeFileName("demo.webm")).toBe("demo.webm");
    expect(safeFileName("/tmp/acme/shot 1.png")).toBe("shot 1.png");
    expect(safeFileName("..\\..\\evil.png")).toBe("evil.png");
    expect(safeFileName("a\u0000b\nc.png")).toBe("a_b_c.png");
    expect(safeFileName("...hidden.png")).toBe("hidden.png");
    expect(safeFileName("..")).toBe("file");
    expect(safeFileName("")).toBe("file");
    expect(safeFileName(`${"x".repeat(200)}.webm`)).toHaveLength(120);
    expect(safeFileName(`${"x".repeat(200)}.webm`).endsWith(".webm")).toBe(true);
  });
});

describe("the file store", () => {
  const PNG = bytes([0x89], "PNG\r\n", [0x1a, 0x0a], "rest of an image");
  let root: string;
  let store: FileStore;
  let pages: Files;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "files-"));
    store = createFileStore({ root, db: openDatabase(":memory:") });
    pages = store.of("pages");
  });

  it("keeps a file under its owner, by name, and serves its media by id", async () => {
    const file = await pages.put("page-1", "shot.png", { bytes: PNG }, { maxBytes: 1000 });
    expect(file).toMatchObject({ name: "shot.png", type: "image/png", size: PNG.length });
    const path = join(root, "pages/page-1", file.id);
    expect(readFileSync(path)).toEqual(Buffer.from(PNG));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(pages.list("page-1")).toEqual([file]);
    expect(store.served(file.id)).toEqual({
      path,
      type: "image/png",
      size: PNG.length,
      feature: "pages",
    });
    // Another feature's part doesn't see it.
    expect(store.of("sessions").list("page-1")).toEqual([]);
  });

  it("copies a regular file from a path, never through a link", async () => {
    const source = join(root, "source.png");
    writeFileSync(source, PNG);
    const file = await pages.put("p", "a.png", { path: source }, { maxBytes: 1000 });
    expect(file.size).toBe(PNG.length);
    symlinkSync(source, join(root, "link.png"));
    await expect(
      pages.put("p", "b.png", { path: join(root, "link.png") }, { maxBytes: 1000 }),
    ).rejects.toThrow(VerbFailure);
    await expect(pages.put("p", "c.png", { path: root }, { maxBytes: 1000 })).rejects.toThrow(
      /isn't a regular file/,
    );
    // A FIFO is refused at once rather than blocking the open until someone writes to it.
    execFileSync("mkfifo", [join(root, "pipe")]);
    await expect(
      pages.put("p", "e.png", { path: join(root, "pipe") }, { maxBytes: 1000 }),
    ).rejects.toThrow(/isn't a regular file/);
    await expect(pages.put("p", "d.png", { path: source }, { maxBytes: 10 })).rejects.toThrow(
      /larger than/,
    );
    expect(readdirSync(join(root, "pages/p"))).toEqual([file.id]);
    expect(readFileSync(join(root, "pages/p", file.id))).toEqual(Buffer.from(PNG));
  });

  it("replaces a name with a new id, so an old address never shows new bytes", async () => {
    const first = await pages.put("p", "a.png", { bytes: PNG }, { maxBytes: 1000 });
    const second = await pages.put("p", "a.png", { bytes: PNG }, { maxBytes: 1000 });
    expect(second.id).not.toBe(first.id);
    expect(store.served(first.id)).toBeNull();
    expect(pages.list("p")).toEqual([second]);
    expect(readdirSync(join(root, "pages/p"))).toEqual([second.id]);
    // macOS folds case: a name differing only in case is another file all the same.
    const upper = await pages.put("p", "A.png", { bytes: PNG }, { maxBytes: 1000 });
    expect(pages.list("p").map((f) => f.name)).toEqual(["a.png", "A.png"]);
    await pages.remove("p", "A.png");
    expect(store.served(upper.id)).toBeNull();
    expect(store.served(second.id)).not.toBeNull();
  });

  it("refuses an empty, oversized or (media only) non-media file, leaving nothing behind", async () => {
    const put = (data: Uint8Array, mediaOnly = true) =>
      pages.put("p", "x.png", { bytes: data }, { maxBytes: 100, mediaOnly });
    await expect(put(bytes(""))).rejects.toThrow(/empty/);
    await expect(put(new Uint8Array(101))).rejects.toThrow(/larger than/);
    await expect(put(bytes("<svg/>"))).rejects.toThrow(/isn't a PNG/);
    expect(readdirSync(join(root, "pages/p"))).toEqual([]);
    // Without mediaOnly it is kept, as a type the route never serves.
    const other = await put(bytes("notes"), false);
    expect(other.type).toBe("application/octet-stream");
    expect(store.served(other.id)).toBeNull();
  });

  it("removes one file or all of an owner's", async () => {
    const a = await pages.put("p", "dir/a.png", { bytes: PNG }, { maxBytes: 1000 });
    const b = await pages.put("p", "b.png", { bytes: PNG }, { maxBytes: 1000 });
    // Named as it was put, the name cleaned the same way.
    await pages.remove("p", "dir/a.png");
    expect(pages.list("p")).toEqual([b]);
    // What is kept reads back by its name; what is gone is refused.
    expect(await pages.read("p", "b.png")).toEqual(Buffer.from(PNG));
    await expect(pages.read("p", "dir/a.png")).rejects.toThrow(/"a.png" is gone/);
    expect(existsSync(join(root, "pages/p", a.id))).toBe(false);
    await pages.removeOwner("p");
    expect(pages.list("p")).toEqual([]);
    expect(existsSync(join(root, "pages/p"))).toBe(false);
  });

  it("refuses an owner that could reach outside its folder", async () => {
    await expect(pages.put("../x", "a.png", { bytes: PNG }, { maxBytes: 1000 })).rejects.toThrow(
      /isn't a file owner/,
    );
  });

  it("at start-up removes files without a row and rows without a file", async () => {
    const kept = await pages.put("p", "a.png", { bytes: PNG }, { maxBytes: 1000 });
    const lost = await pages.put("p", "b.png", { bytes: PNG }, { maxBytes: 1000 });
    rmSync(join(root, "pages/p", lost.id));
    writeFileSync(join(root, "pages/p/.tmp-cut-off"), "half");
    // What isn't a feature's owner folder is never touched.
    mkdirSync(join(root, "Not A Feature"));
    writeFileSync(join(root, "Not A Feature/x"), "kept");
    writeFileSync(join(root, "pages/stray"), "kept");
    await store.check();
    expect(existsSync(join(root, "Not A Feature/x"))).toBe(true);
    expect(existsSync(join(root, "pages/stray"))).toBe(true);
    expect(pages.list("p")).toEqual([kept]);
    expect(store.served(lost.id)).toBeNull();
    expect(readdirSync(join(root, "pages/p"))).toEqual([kept.id]);
  });
});

describe("named copies", () => {
  let root: string;
  let store: FileStore;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "copies-"));
    store = createFileStore({ root, db: openDatabase(":memory:") });
  });

  it("keeps a readable name, numbered when taken, mode 0600, in the owner's folder", async () => {
    const copies = store.of("sessions").copies;
    const first = await copies.put("s1", "notes.md", Buffer.from("one"), { maxBytes: 10 });
    const second = await copies.put("s1", "../Notes.md", Buffer.from("two"), { maxBytes: 10 });
    expect(first).toEqual({
      name: "notes.md",
      path: join(copies.folder("s1"), "notes.md"),
      size: 3,
    });
    expect(copies.folder("s1")).toBe(join(root, "_copies/sessions/s1"));
    expect(readFileSync(second.path, "utf8")).toBe("two");
    expect(statSync(first.path).mode & 0o777).toBe(0o600);
    await expect(copies.put("s1", "e.txt", Buffer.alloc(0), { maxBytes: 10 })).rejects.toThrow(
      /empty/,
    );
    await expect(copies.put("s1", "big.txt", Buffer.alloc(11), { maxBytes: 10 })).rejects.toThrow(
      /larger than/,
    );
  });

  it("never writes through a link already in the folder", async () => {
    const copies = store.of("sessions").copies;
    const outside = join(mkdtempSync(join(tmpdir(), "out-")), "target.txt");
    writeFileSync(outside, "kept");
    symlinkSync(outside, join(copies.folder("s1"), "a.txt"));
    expect((await copies.put("s1", "a.txt", Buffer.from("new"), { maxBytes: 10 })).name).toBe(
      "a-2.txt",
    );
    expect(readFileSync(outside, "utf8")).toBe("kept");
  });

  it("sweeps copies past their age and the folders left empty", async () => {
    const copies = store.of("sessions").copies;
    const old = await copies.put("s1", "old.md", Buffer.from("o"), { maxBytes: 10 });
    const kept = await copies.put("s2", "new.md", Buffer.from("n"), { maxBytes: 10 });
    const longAgo = new Date(Date.now() - 31 * 86_400_000);
    utimesSync(old.path, longAgo, longAgo);
    // A folder a launch just made stays; an old empty one goes.
    const young = copies.folder("s3");
    const stale = copies.folder("s4");
    utimesSync(stale, longAgo, longAgo);
    // Never through a link: an old file behind a link in a folder, or behind a linked folder.
    const outside = mkdtempSync(join(tmpdir(), "out-"));
    writeFileSync(join(outside, "theirs.md"), "x");
    utimesSync(join(outside, "theirs.md"), longAgo, longAgo);
    symlinkSync(join(outside, "theirs.md"), join(copies.folder("s5"), "link.md"));
    symlinkSync(outside, join(root, "_copies/sessions/s6"));
    await copies.sweep(30 * 86_400_000);
    expect(existsSync(old.path)).toBe(false);
    expect(existsSync(kept.path)).toBe(true);
    expect(existsSync(young)).toBe(true);
    expect(existsSync(stale)).toBe(false);
    expect(readFileSync(join(outside, "theirs.md"), "utf8")).toBe("x");
  });

  it("stays out of the start-up check, and goes with its owner", async () => {
    const copies = store.of("sessions").copies;
    const copy = await copies.put("s1", "notes.md", Buffer.from("x"), { maxBytes: 10 });
    await store.check();
    expect(existsSync(copy.path)).toBe(true);
    await copies.remove("s1", "../notes.md");
    expect(existsSync(copy.path)).toBe(true);
    await copies.removeOwner("s1");
    expect(existsSync(join(root, "_copies/sessions/s1"))).toBe(false);
  });
});

describe("ctx.files", () => {
  it("is the verb's own feature's part, and the manifest's in its start hook", async () => {
    const db = openDatabase(":memory:");
    const files = createFileStore({ root: mkdtempSync(join(tmpdir(), "ctx-")), db });
    const registry = createRegistry([], { files });
    const started: (Files | undefined)[] = [];
    const lister = (name: string) =>
      defineFeature({
        name,
        description: "Lists an owner's files.",
        start: async (ctx) => void started.push(ctx.files),
        verbs: [
          defineVerb({
            name: `${name}.list`,
            description: "Lists.",
            input: z.object({}),
            output: z.object({ names: z.array(z.string()) }),
            run: async (_, ctx) => ({ names: ctx.files!.list("o").map((f) => f.name) }),
          }),
        ],
      });
    const runtime = createFeatureRuntime({ registry, db, bus: createEventBus() });
    await runtime.apply([lister("alpha"), lister("beta")]);
    await files.of("alpha").put("o", "a.png", { bytes: bytes([0x89], "PNG") }, { maxBytes: 99 });
    const call = createVerbContext({ registry, db, bus: createEventBus() }).call!;
    expect(await call("alpha.list", {})).toEqual({ names: ["a.png"] });
    expect(await call("beta.list", {})).toEqual({ names: [] });
    expect(started[0]!.list("o").map((f) => f.name)).toEqual(["a.png"]);
    expect(createVerbContext({ registry, db, bus: createEventBus() }).files).toBeUndefined();
    // Core's own verbs get none.
    let hubFiles: unknown = "unset";
    const hubFeature = defineFeature({
      name: "agentlist",
      description: "Asked for its agents by core's hub.agents.",
      verbs: [],
      agents: async (ctx) => {
        hubFiles = ctx.files;
        return [];
      },
    });
    await runtime.apply([lister("alpha"), lister("beta"), hubFeature]);
    await call("hub.agents", {});
    expect(hubFiles).toBeUndefined();
  });
});
