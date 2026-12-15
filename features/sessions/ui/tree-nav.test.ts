import { describe, expect, it } from "vite-plus/test";
import { pickProject } from "./last-project.ts";
import { sessionKey } from "./tree-nav.ts";

const press = (key: string, mod = false) => ({ key, mod, shift: false, alt: false });

describe("sessionKey", () => {
  it("opens a session on the right, renames and deletes sessions and groups", () => {
    expect(sessionKey("session:a", press("Enter", true))).toEqual({
      type: "open",
      node: "session:a",
      pane: "right",
    });
    expect(sessionKey("session:a", press("F2"))).toEqual({ type: "rename", node: "session:a" });
    expect(sessionKey("sessions.group:g", press("F2"))).toEqual({
      type: "rename",
      node: "sessions.group:g",
    });
    expect(sessionKey("sessions.group:g", press("Backspace", true))).toEqual({
      type: "delete",
      node: "sessions.group:g",
    });
  });

  it("leaves other rows' keys and plain keys alone", () => {
    expect(sessionKey("project:p", press("F2"))).toBeNull();
    expect(sessionKey("ticket:t", press("Backspace", true))).toBeNull();
    expect(sessionKey("sessions.group:g", press("Enter", true))).toBeNull();
    expect(sessionKey("session:a", press("ArrowDown"))).toBeNull();
    expect(sessionKey("session:a", { ...press("F2"), shift: true })).toBeNull();
  });
});

describe("pickProject", () => {
  it("takes the asked project, else the last used, else the first", () => {
    expect(pickProject(["p1", "p2"], "p2", "p1")).toBe("p2");
    expect(pickProject(["p1", "p2"], "", "p2")).toBe("p2");
    expect(pickProject(["p1", "p2"], undefined, "gone")).toBe("p1");
    expect(pickProject([], undefined, null)).toBe("");
  });
});
