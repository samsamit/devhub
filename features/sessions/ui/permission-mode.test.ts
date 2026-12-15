import { describe, expect, it } from "vite-plus/test";
import { PERMISSION_MODES, isRisky, nextInCycle, startsWith } from "./permission-mode.ts";

describe("Shift+Tab's cycle", () => {
  it("goes default → accept edits → plan → default, as in Claude Code", () => {
    expect(nextInCycle("default")).toBe("acceptEdits");
    expect(nextInCycle("acceptEdits")).toBe("plan");
    expect(nextInCycle("plan")).toBe("default");
  });

  it("never enters a risky mode, and leaves one for default", () => {
    for (const mode of PERMISSION_MODES) expect(isRisky(nextInCycle(mode))).toBe(false);
    expect(nextInCycle("bypassPermissions")).toBe("default");
    expect(nextInCycle("dontAsk")).toBe("default");
    expect(nextInCycle("auto")).toBe("default");
  });
});

it("starts a session directly only in modes no looser than default", () => {
  expect(PERMISSION_MODES.filter(startsWith)).toEqual(["default", "plan"]);
});
