import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { keptFolder, seedable } from "./scratch.ts";

const tmp = () => mkdtempSync(join(realpathSync(tmpdir()), "dev-hub-scratch-test-"));

describe("keptFolder", () => {
  it("names the daily or development data, and folders inside them", () => {
    const user = tmp();
    mkdirSync(join(user, ".dev-hub", "inner"), { recursive: true });
    expect(keptFolder(join(user, ".dev-hub"), user)).toBe(".dev-hub");
    expect(keptFolder(join(user, ".dev-hub", "inner"), user)).toBe(".dev-hub");
    expect(keptFolder(join(user, ".dev-hub-dev"), user)).toBe(".dev-hub-dev");
  });

  it("passes a scratch folder, including a sibling with a longer name", () => {
    const user = tmp();
    expect(keptFolder(join(user, "scratch"), user)).toBeUndefined();
    expect(keptFolder(join(user, ".dev-hub-ws", "x"), user)).toBeUndefined();
  });
});

describe("seedable", () => {
  it("seeds a missing or empty folder", () => {
    const home = tmp();
    expect(seedable(home, ".m")).toBe("empty");
    expect(seedable(join(home, "missing"), ".m")).toBe("empty");
  });

  it("wipes only a folder an earlier run marked", () => {
    const home = tmp();
    writeFileSync(join(home, "dev-hub.db"), "");
    expect(seedable(home, ".m")).toEqual({ refuse: `${home} has other data; use an empty folder` });
    writeFileSync(join(home, ".m"), "");
    expect(seedable(home, ".m")).toBe("ours");
  });

  it("refuses a file", () => {
    const file = join(tmp(), "f");
    writeFileSync(file, "");
    expect(seedable(file, ".m")).toEqual({ refuse: `${file} is not a folder` });
  });
});
