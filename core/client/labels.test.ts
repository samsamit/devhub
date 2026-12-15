import { describe, expect, it } from "vite-plus/test";
import { nameLabel } from "./labels.ts";

describe("nameLabel", () => {
  it("reads a stored name as words, the first capitalised", () => {
    expect(nameLabel("in_progress")).toBe("In progress");
    expect(nameLabel("in_review_2")).toBe("In review 2");
    expect(nameLabel("todo")).toBe("Todo");
    expect(nameLabel("doing")).toBe("Doing");
  });

  it("drops the prefix a slug gives a leading digit, and keeps a name with no words", () => {
    expect(nameLabel("s_1_ready")).toBe("1 ready");
    expect(nameLabel("s_ops")).toBe("S ops");
    expect(nameLabel("_")).toBe("_");
    expect(nameLabel("")).toBe("");
  });
});
