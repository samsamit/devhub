import { tmpdir } from "node:os";
import { expect, it } from "vite-plus/test";
import { profileFor, splitLink } from "./pair.ts";

it("splits a pairing link into the address and its code", () => {
  expect(splitLink("http://localhost:5470/#pair=abc_-1")).toEqual({
    base: "http://localhost:5470",
    code: "abc_-1",
  });
  expect(splitLink("http://localhost:5470")).toEqual({ base: "http://localhost:5470" });
});

it("keeps one browser profile per address, in the temp folder", () => {
  expect(profileFor("http://localhost:5470")).toBe(
    `${tmpdir()}/dev-hub-scripted-browser/localhost_5470`,
  );
});
