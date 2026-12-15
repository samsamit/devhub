// commandLineText: a command line as the person reads it on a setting proposal's
// card (ADR 0016), so no argument passes for two or for another.

import { describe, expect, it } from "vite-plus/test";
import { commandLineText } from "../commands.ts";

describe("commandLineText", () => {
  it("shows plain arguments as they are", () => {
    expect(commandLineText("/usr/bin/pnpm", ["workspace", "--from", "main"])).toBe(
      "/usr/bin/pnpm workspace --from main",
    );
  });

  it("quotes an empty argument and one with whitespace, a quote or a backslash", () => {
    expect(commandLineText("run", ["", "my repo", 'say"hi', "it's", "a\\b", "tab\there"])).toBe(
      'run "" "my repo" "say\\"hi" "it\'s" "a\\\\b" "tab\\there"',
    );
  });

  it("writes characters that can't be seen escaped", () => {
    // A right-to-left override, a zero-width space, an escape and a C1 control.
    expect(commandLineText("run", ["a‮b", "x​y", "\u001b[31m", "\u0085"])).toBe(
      'run "a\\u202eb" "x\\u200by" "\\u001b[31m" "\\u0085"',
    );
  });
});
