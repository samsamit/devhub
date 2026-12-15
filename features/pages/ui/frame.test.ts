// The frame's messages (ADR 0003): only this render's frame, with its token
// and a known shape, is heard; only http(s) and mailto links open.

import { describe, expect, it } from "vite-plus/test";
import { acceptMessage, MAX_HEIGHT, randomHex, safeLinkUrl } from "./frame.ts";

const frame = { name: "frame window" };
const token = "a".repeat(32);
const from = (data: unknown, source: unknown = frame) =>
  acceptMessage({ source, data }, frame, token);

describe("acceptMessage", () => {
  it("hears the frame's height, anchor and link messages", () => {
    expect(from({ dh: token, type: "height", height: 812.4 })).toEqual({
      type: "height",
      height: 812,
    });
    expect(from({ dh: token, type: "anchor", top: 40 })).toEqual({ type: "anchor", top: 40 });
    expect(from({ dh: token, type: "link", url: "https://x.example" })).toEqual({
      type: "link",
      url: "https://x.example",
    });
  });

  it("hears section boxes, clamped, dropping a malformed one", () => {
    expect(
      from({
        dh: token,
        type: "sections",
        boxes: [
          { anchor: "costs", top: 10, left: -5, width: 300, height: 9e9 },
          { anchor: 'x"><img', top: 1, left: 1, width: 1, height: 1 },
          { anchor: "nan", top: Number.NaN, left: 1, width: 1, height: 1 },
          null,
        ],
      }),
    ).toEqual({
      type: "sections",
      boxes: [{ anchor: "costs", top: 10, left: 0, width: 300, height: MAX_HEIGHT }],
    });
    expect(
      from({ dh: token, type: "sections", boxes: Array.from({ length: 501 }, () => ({})) }),
    ).toBeNull();
    expect(from({ dh: token, type: "sections", boxes: [] }, { other: true })).toBeNull();
  });

  it("hears that the page is being left by its token alone, as its window is gone", () => {
    expect(from({ dh: token, type: "leaving" })).toEqual({ type: "leaving" });
    expect(from({ dh: token, type: "leaving" }, null)).toEqual({ type: "leaving" });
    expect(from({ dh: "b".repeat(32), type: "leaving" }, null)).toBeNull();
  });

  it("refuses another window, a wrong or missing token, and an unknown shape", () => {
    expect(from({ dh: token, type: "height", height: 10 }, { other: true })).toBeNull();
    expect(from({ dh: token, type: "height", height: 10 }, null)).toBeNull();
    expect(acceptMessage({ source: null, data: { dh: token } }, null, token)).toBeNull();
    expect(from({ dh: "b".repeat(32), type: "height", height: 10 })).toBeNull();
    expect(from({ type: "height", height: 10 })).toBeNull();
    expect(from({ dh: token, type: "eval", code: "1" })).toBeNull();
    expect(from({ dh: token, type: "height", height: "10" })).toBeNull();
    expect(from({ dh: token, type: "link", url: 5 })).toBeNull();
    expect(from("height")).toBeNull();
  });

  it("clamps heights and tops", () => {
    expect(from({ dh: token, type: "height", height: 1e12 })).toEqual({
      type: "height",
      height: MAX_HEIGHT,
    });
    expect(from({ dh: token, type: "height", height: -5 })).toEqual({ type: "height", height: 0 });
    expect(from({ dh: token, type: "height", height: Number.NaN })).toBeNull();
  });
});

describe("safeLinkUrl", () => {
  const app = "http://localhost:5280";
  it("opens http, https and mailto only, never dev-hub's own address", () => {
    expect(safeLinkUrl("https://example.com/a", app)).toBe("https://example.com/a");
    expect(safeLinkUrl("http://localhost:3000/", app)).toBe("http://localhost:3000/");
    expect(safeLinkUrl("mailto:a@example.com", app)).toBe("mailto:a@example.com");
    expect(safeLinkUrl("http://localhost:5280/api/verbs", app)).toBeNull();
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "about:blank",
      "nope",
    ]) {
      expect(safeLinkUrl(bad, app), bad).toBeNull();
    }
  });
});

describe("randomHex", () => {
  it("gives fresh hex each time", () => {
    const a = randomHex();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(randomHex()).not.toBe(a);
  });
});
