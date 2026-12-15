import { describe, expect, it } from "vite-plus/test";
import type { Role } from "../contract.ts";
import { nameFor, rememberedMembers } from "./NewRoomView.tsx";

const role = (name: string): Role => ({
  name,
  description: null,
  systemPrompt: "replace",
  tools: null,
  disallowedTools: null,
  model: null,
  effort: null,
  ignored: [],
  problems: [],
  path: `/lib/${name}.md`,
});

describe("the New room form", () => {
  it("names a member after its role, unique and never a reserved name", () => {
    expect(nameFor("dev-hub:builder", [])).toBe("builder");
    expect(nameFor("dev-hub:builder", ["builder", "builder-2"])).toBe("builder-3");
    expect(nameFor("dev-hub:lead", [])).toBe("lead-1");
    expect(nameFor("dev-hub:Spec Reviewer", [])).toBe("spec-reviewer");
  });

  it("remembers the last members, dropping roles no longer on the roster", () => {
    const saved = [
      { name: "builder", role: "dev-hub:builder" },
      { name: "gone", role: "dev-hub:gone" },
    ];
    expect(rememberedMembers(saved, [role("dev-hub:builder")])).toEqual([saved[0]]);
    expect(rememberedMembers(undefined, [role("dev-hub:builder")])).toEqual([]);
  });
});
