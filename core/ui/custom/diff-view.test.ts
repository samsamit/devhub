import { describe, expect, it } from "vite-plus/test";
import { diffToLines } from "./DiffView.tsx";

const text = (changed: string) =>
  "abcdefghijklmnop"
    .split("")
    .map((c, i) => (i === 8 ? changed : c))
    .join("\n") + "\n";

describe("diffToLines", () => {
  it("folds long unchanged runs by default", () => {
    expect(diffToLines(text("i"), text("X")).some((l) => "fold" in l)).toBe(true);
  });
  it("shows every line with fold off", () => {
    const lines = diffToLines(text("i"), text("X"), false);
    expect(lines.some((l) => "fold" in l)).toBe(false);
    expect(lines).toHaveLength(17);
  });
});
