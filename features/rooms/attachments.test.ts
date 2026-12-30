// A room message's images and files are kept all or none (T-123).

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileStore, openDatabase, type Files, type VerbContext } from "@dev-hub/core";
import { afterEach, expect, it } from "vite-plus/test";
import { keepAttachments } from "./attachments.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("takes back what it kept when a later file can't be written", async () => {
  const root = mkdtempSync(join(tmpdir(), "dev-hub-room-files-"));
  roots.push(root);
  const files = createFileStore({ root, db: openDatabase(":memory:") }).of("rooms");
  let puts = 0;
  const failing: Files = {
    ...files,
    put: async (...args) => {
      if (++puts === 2) throw new Error("disk full");
      return files.put(...args);
    },
  };
  let owner = "";
  const watching: Files = {
    ...failing,
    removeOwner: async (id) => {
      owner = id;
      await files.removeOwner(id);
    },
  };
  const data = (text: string) => Buffer.from(text).toString("base64");
  await expect(
    keepAttachments(
      { files: watching } as VerbContext,
      [],
      [
        { name: "a.md", data: data("a") },
        { name: "b.md", data: data("b") },
      ],
    ),
  ).rejects.toThrow("disk full");
  expect(owner).not.toBe("");
  expect(files.list(owner)).toEqual([]);
});

it("keeps two long names apart where the store cuts them", async () => {
  const root = mkdtempSync(join(tmpdir(), "dev-hub-room-files-"));
  roots.push(root);
  const files = createFileStore({ root, db: openDatabase(":memory:") }).of("rooms");
  const long = `${"a".repeat(130)}.md`;
  const kept = await keepAttachments(
    { files } as VerbContext,
    [],
    [
      { name: long, data: Buffer.from("one").toString("base64") },
      { name: long, data: Buffer.from("two").toString("base64") },
    ],
  );
  const names = kept!.attachments.map((a) => a.name);
  expect(new Set(names).size).toBe(2);
  expect(names[1]).toMatch(/^2-a+\.md$/);
  expect(files.list(kept!.id)).toHaveLength(2);
});
