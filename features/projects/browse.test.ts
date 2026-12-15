// projects.browse: the folder browser's listing. The POSIX and Windows rules
// run on a fake file system through path.posix and path.win32, so both are
// checked on any machine; the verb itself runs on a real temp folder.

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { agentRefusal, keptToProjects, migrate, openDatabase } from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  browseFolders,
  crumbsOf,
  FOLDER_LIMIT,
  FolderError,
  parentOf,
  type FolderFs,
} from "./folders.ts";
import manifest from "./manifest.ts";
import { add } from "./verbs/add.ts";
import { browse } from "./verbs/browse.ts";

/**
 * A fake file system: each listed path is a folder; `files` are files;
 * `errors` make reading a folder fail with that code; `links` point at folders.
 */
function fakeFs(
  p: path.PlatformPath,
  folders: string[],
  {
    files = [] as string[],
    errors = {} as Record<string, string>,
    links = {} as Record<string, string>,
  } = {},
): FolderFs {
  const dirs = new Set(folders);
  const fail = (code: string) => Object.assign(new Error(code), { code });
  return {
    readdir: async (dir) => {
      if (errors[dir]) throw fail(errors[dir]);
      if (files.includes(dir)) throw fail("ENOTDIR");
      if (!dirs.has(dir)) throw fail("ENOENT");
      const names = new Map<string, "dir" | "file" | "link">();
      for (const d of dirs) if (d !== dir && p.dirname(d) === dir) names.set(p.basename(d), "dir");
      for (const f of files) if (p.dirname(f) === dir) names.set(p.basename(f), "file");
      for (const l of Object.keys(links))
        if (p.dirname(l) === dir) names.set(p.basename(l), "link");
      return [...names].map(([name, kind]) => ({
        name,
        isDirectory: () => kind === "dir",
        isSymbolicLink: () => kind === "link",
      }));
    },
    isDirectory: async (at) => dirs.has(links[at] ?? at),
    exists: async (at) => dirs.has(at) || files.includes(at),
    realpath: async (at) => links[at] ?? at,
  };
}

const posixOpts = (fs: FolderFs, more = {}) => ({
  path: path.posix,
  fs,
  home: "/home/ada",
  projects: new Set<string>(),
  ...more,
});

describe("POSIX paths (path.posix)", () => {
  const fs = fakeFs(
    path.posix,
    [
      "/",
      "/home",
      "/home/ada",
      "/home/ada/work",
      "/home/ada/work/repo",
      "/home/ada/work/repo/.git",
      "/home/ada/Zeta",
      "/home/ada/.config",
      "/home/ada/notes",
    ],
    {
      files: ["/home/ada/readme.txt"],
      errors: { "/root": "EACCES", "/srv": "EPERM", "/mnt/nas": "EIO" },
      links: { "/home/ada/linked": "/home/ada/work" },
    },
  );

  it("starts at the home folder, with its parent and only its subfolders, by name", async () => {
    const listing = await browseFolders(undefined, posixOpts(fs));
    expect(listing.path).toBe("/home/ada");
    expect(listing.parent).toBe("/home");
    expect(listing.folders.map((f) => f.name)).toEqual(["linked", "notes", "work", "Zeta"]);
    expect(listing.folders.find((f) => f.name === "work")?.path).toBe("/home/ada/work");
    expect(listing.truncated).toBe(false);
  });

  it("lists hidden folders only when asked, marked hidden", async () => {
    const listing = await browseFolders("/home/ada", posixOpts(fs, { showHidden: true }));
    expect(listing.folders.find((f) => f.name === ".config")).toMatchObject({ hidden: true });
  });

  it("expands ~ and ~/…, and joins and normalises the path", async () => {
    expect((await browseFolders("~", posixOpts(fs))).path).toBe("/home/ada");
    expect((await browseFolders("~/work", posixOpts(fs))).path).toBe("/home/ada/work");
    expect((await browseFolders("/home/ada/work/repo/../", posixOpts(fs))).path).toBe(
      "/home/ada/work",
    );
    expect((await browseFolders("/home/ada/work", posixOpts(fs))).folders[0]?.path).toBe(
      "/home/ada/work/repo",
    );
  });

  it("marks git repos and folders that are already projects", async () => {
    const listing = await browseFolders(
      "/home/ada/work",
      posixOpts(fs, { projects: new Set(["/home/ada/work/repo"]) }),
    );
    expect(listing.folders).toEqual([
      { name: "repo", path: "/home/ada/work/repo", hidden: false, git: true, project: true },
    ]);
  });

  it("has crumbs from / down to the folder", async () => {
    expect((await browseFolders("~/work", posixOpts(fs))).crumbs.map((c) => c.path)).toEqual([
      "/",
      "/home",
      "/home/ada",
      "/home/ada/work",
    ]);
  });

  it("stops at / with no parent", async () => {
    expect((await browseFolders("/", posixOpts(fs))).parent).toBeNull();
    expect(parentOf("/", path.posix)).toBeNull();
  });

  it("answers a folder it may not read with an empty list and why, still with its parent", async () => {
    expect(await browseFolders("/root", posixOpts(fs))).toEqual({
      path: "/root",
      parent: "/",
      crumbs: [
        { name: "/", path: "/" },
        { name: "root", path: "/root" },
      ],
      folders: [],
      truncated: false,
      unreadable: "dev-hub isn't allowed to read /root",
    });
  });

  it("answers EPERM like EACCES, and any other read error with its code", async () => {
    expect((await browseFolders("/srv", posixOpts(fs))).unreadable).toBe(
      "dev-hub isn't allowed to read /srv",
    );
    expect(await browseFolders("/mnt/nas", posixOpts(fs))).toMatchObject({
      path: "/mnt/nas",
      parent: "/mnt",
      folders: [],
      unreadable: "dev-hub couldn't read /mnt/nas (EIO)",
    });
  });

  it("marks a link whose target is a project", async () => {
    const listing = await browseFolders(
      "/home/ada",
      posixOpts(fs, { projects: new Set(["/home/ada/work"]) }),
    );
    expect(listing.folders.find((f) => f.name === "linked")).toMatchObject({ project: true });
  });

  it("doesn't look into the folders it is told not to (macOS's guarded ones)", async () => {
    const listing = await browseFolders(
      "/home/ada/work",
      posixOpts(fs, { noPeek: new Set(["/home/ada/work/repo"]) }),
    );
    expect(listing.folders[0]).toMatchObject({ name: "repo", git: false });
  });

  it("keeps a backslash after ~ as part of a name", async () => {
    await expect(browseFolders("~\\work", posixOpts(fs))).rejects.toThrow(FolderError);
  });

  it("refuses a relative path, a missing folder and a file", async () => {
    await expect(browseFolders("work", posixOpts(fs))).rejects.toThrow(FolderError);
    await expect(browseFolders("/nope", posixOpts(fs))).rejects.toThrow(
      "there is no folder at /nope",
    );
    await expect(browseFolders("/home/ada/readme.txt", posixOpts(fs))).rejects.toThrow(
      "is not a folder",
    );
  });

  it("lists at most FOLDER_LIMIT folders and says it left some out", async () => {
    const many = Array.from({ length: FOLDER_LIMIT + 1 }, (_, i) => `/big/d${i}`);
    const listing = await browseFolders("/big", posixOpts(fakeFs(path.posix, ["/big", ...many])));
    expect(listing.folders).toHaveLength(FOLDER_LIMIT);
    expect(listing.truncated).toBe(true);
  });
});

describe("Windows paths (path.win32)", () => {
  const fs = fakeFs(path.win32, [
    "C:\\",
    "C:\\Users",
    "C:\\Users\\ada",
    "C:\\Users\\ada\\src",
    "C:\\Users\\ada\\src\\.git",
    "C:\\$Recycle.Bin",
    "C:\\System Volume Information",
    "D:\\",
    "\\\\server\\share",
    "\\\\server\\share\\team",
  ]);
  const opts = (more = {}) => ({
    path: path.win32,
    fs,
    home: "C:\\Users\\ada",
    projects: new Set<string>(),
    ...more,
  });

  it("starts at home and joins with backslashes", async () => {
    const listing = await browseFolders(undefined, opts());
    expect(listing.path).toBe("C:\\Users\\ada");
    expect(listing.parent).toBe("C:\\Users");
    expect(listing.folders).toEqual([
      { name: "src", path: "C:\\Users\\ada\\src", hidden: false, git: true, project: false },
    ]);
  });

  it("takes forward slashes, ~\\ and a bare drive letter", async () => {
    expect((await browseFolders("C:/Users/ada", opts())).path).toBe("C:\\Users\\ada");
    expect((await browseFolders("~\\src", opts())).path).toBe("C:\\Users\\ada\\src");
    expect((await browseFolders("C:", opts())).path).toBe("C:\\");
  });

  it("has the drives above a drive root, and lists them at the root", async () => {
    expect((await browseFolders("C:\\", opts())).parent).toBe("");
    const drives = await browseFolders("", opts({ projects: new Set(["D:\\"]) }));
    expect(drives).toEqual({
      path: "",
      parent: null,
      crumbs: [{ name: "Drives", path: "" }],
      truncated: false,
      folders: [
        { name: "C:", path: "C:\\", hidden: false, git: false, project: false },
        { name: "D:", path: "D:\\", hidden: false, git: false, project: true },
      ],
    });
  });

  it("has crumbs from the drives down, and from a share's root", async () => {
    expect((await browseFolders("C:\\Users\\ada", opts())).crumbs).toEqual([
      { name: "Drives", path: "" },
      { name: "C:", path: "C:\\" },
      { name: "Users", path: "C:\\Users" },
      { name: "ada", path: "C:\\Users\\ada" },
    ]);
    expect(crumbsOf("\\\\server\\share\\team", path.win32)).toEqual([
      { name: "\\\\server\\share", path: "\\\\server\\share\\" },
      { name: "team", path: "\\\\server\\share\\team" },
    ]);
  });

  it("marks projects without regard to case", async () => {
    const listing = await browseFolders(
      "C:\\Users\\ada",
      opts({ projects: new Set(["c:\\users\\ada\\SRC"]) }),
    );
    expect(listing.folders[0]).toMatchObject({ name: "src", project: true });
  });

  it("hides $ folders unless asked", async () => {
    expect((await browseFolders("C:\\", opts())).folders.map((f) => f.name)).toEqual(["Users"]);
    expect(
      (await browseFolders("C:\\", opts({ showHidden: true }))).folders.map((f) => f.name),
    ).toEqual(["$Recycle.Bin", "System Volume Information", "Users"]);
  });

  it("stops at a UNC share root", async () => {
    expect((await browseFolders("\\\\server\\share\\team", opts())).parent).toBe(
      "\\\\server\\share\\",
    );
    expect(parentOf("\\\\server\\share\\", path.win32)).toBeNull();
  });

  it("refuses a path on no drive", async () => {
    await expect(browseFolders("\\Users", opts())).rejects.toThrow("not an absolute path");
    await expect(browseFolders("Users", opts())).rejects.toThrow("not an absolute path");
  });
});

describe("projects.browse", () => {
  let ctx: Parameters<typeof browse.run>[1];
  let dir: string;
  beforeEach(() => {
    const db = openDatabase(":memory:");
    migrate(db, [manifest]);
    ctx = { db, emit: () => {} };
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "dev-hub-browse-")));
  });

  it("starts at the home folder", async () => {
    expect((await browse.run({}, ctx)).path).toBe(homedir());
  });

  it("lists real subfolders, following links to folders, and marks repos and projects", async () => {
    mkdirSync(path.join(dir, "repo", ".git"), { recursive: true });
    mkdirSync(path.join(dir, "plain"));
    mkdirSync(path.join(dir, ".hidden"));
    writeFileSync(path.join(dir, "file.txt"), "x");
    symlinkSync(path.join(dir, "plain"), path.join(dir, "via-link"));
    await add.run({ path: path.join(dir, "plain") }, ctx);

    const listing = await browse.run({ path: dir }, ctx);
    expect(listing.parent).toBe(path.dirname(dir));
    expect(listing.folders.map((f) => [f.name, f.git, f.project])).toEqual([
      ["plain", false, true],
      ["repo", true, false],
      ["via-link", false, true],
    ]);
    const hidden = await browse.run({ path: dir, showHidden: true }, ctx);
    expect(hidden.folders.map((f) => f.name)).toContain(".hidden");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "answers a folder it may not read without failing",
    async () => {
      const locked = path.join(dir, "locked");
      mkdirSync(locked);
      chmodSync(locked, 0o000);
      try {
        const listing = await browse.run({ path: locked }, ctx);
        expect(listing).toMatchObject({ path: locked, parent: dir, folders: [] });
        expect(listing.unreadable).toContain("isn't allowed");
      } finally {
        chmodSync(locked, 0o755);
      }
    },
  );

  it("fails plainly for a missing folder or a relative path", async () => {
    await expect(browse.run({ path: path.join(dir, "nope") }, ctx)).rejects.toThrow(
      "there is no folder",
    );
    await expect(browse.run({ path: "relative/dir" }, ctx)).rejects.toThrow("not an absolute path");
  });

  it("is a read verb any agent may call, scoped beyond projects so no session's own tools offer it", async () => {
    expect(browse.risk).toBe("read");
    expect(agentRefusal(browse)).toBeUndefined();
    expect(browse.scope).toBe("beyond");
    expect(keptToProjects(browse)).toBe(false);
  });
});
