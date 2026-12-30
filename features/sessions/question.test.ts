// A question's heading and body (T-114, docs/specs/questions.md).

import { describe, expect, it } from "vite-plus/test";
import { splitQuestion } from "./question.ts";

describe("splitQuestion", () => {
  it.each([
    ["Merge?", { heading: "Merge?", body: "" }],
    ["Merge?\n\nThe acme fix **passes**.", { heading: "Merge?", body: "The acme fix **passes**." }],
    ["\n  Merge?  \r\n\r\nFirst.\r\nSecond.", { heading: "Merge?", body: "First.\nSecond." }],
  ])("splits %j", (text, parts) => expect(splitQuestion(text)).toEqual(parts));
});
