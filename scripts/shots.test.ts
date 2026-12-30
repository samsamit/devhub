import { describe, expect, it } from "vite-plus/test";
import {
  layoutFor,
  pageOverflow,
  paneScrollProblems,
  scrollingBoxes,
  settingsPageOf,
  settingsStepsOf,
  slug,
} from "./shots.ts";

describe("shots layoutFor", () => {
  it("saves no layout for home", () => {
    expect(layoutFor("home")).toBeNull();
  });

  it("saves a center view with its params, and a right view after +", () => {
    expect(JSON.parse(layoutFor("lead+session:id=a1,tab=x=y")!)).toEqual({
      views: {
        center: { kind: "lead", params: {} },
        right: { kind: "session", params: { id: "a1", tab: "x=y" } },
      },
    });
  });

  it("refuses more than two views or an empty kind", () => {
    expect(() => layoutFor("a+b+c")).toThrow(/not a view/);
    expect(() => layoutFor("+lead")).toThrow(/not a view/);
    expect(() => layoutFor("/api/verbs")).toThrow(/not a view/);
  });
});

describe("shots settingsPageOf", () => {
  it("reads a Settings page's id, or none for Settings as the gear opens it", () => {
    expect(settingsPageOf("settings")).toBe("");
    expect(settingsPageOf("settings:hub.features")).toBe("hub.features");
    expect(settingsPageOf("settings:sessions.account")).toBe("sessions.account");
  });

  it("leaves shell views alone, and saves no layout for Settings", () => {
    expect(settingsPageOf("lead")).toBeNull();
    expect(settingsPageOf("settings+lead")).toBeNull();
    expect(settingsPageOf("settings:hub.projects>Settings for a>Card")).toBe("hub.projects");
    expect(settingsStepsOf("settings:hub.projects>Settings for a>Card")).toEqual([
      "Settings for a",
      "Card",
    ]);
    expect(settingsStepsOf("settings:lead")).toEqual([]);
    expect(layoutFor("settings:schedules")).toBeNull();
    expect(slug("settings:hub.projects")).toBe("settings-hub-projects");
  });
});

describe("shots slug", () => {
  it("names a file after the view", () => {
    expect(slug("lead+session:id=a1")).toBe("lead-session-id-a1");
    expect(slug("+")).toBe("root");
  });
});

describe("shots pageOverflow", () => {
  it("is null when the page fits its window", () => {
    expect(
      pageOverflow({ scrollWidth: 1280, scrollHeight: 800, clientWidth: 1280, clientHeight: 800 }),
    ).toBeNull();
  });

  it("says how far the page scrolls each way", () => {
    expect(
      pageOverflow({ scrollWidth: 1300, scrollHeight: 1293, clientWidth: 1280, clientHeight: 800 }),
    ).toEqual({ x: 20, y: 493 });
  });
});

describe("shots scrollingBoxes", () => {
  const box = (name: string, overflowY: string, scrollHeight: number, clientHeight = 500) => ({
    name,
    overflowY,
    scrollHeight,
    clientHeight,
  });

  it("names the boxes that scroll down: overflow auto or scroll, content past their height", () => {
    expect(
      scrollingBoxes([
        box("tree", "auto", 1282),
        box("panel", "scroll", 900),
        box("clipped", "hidden", 900),
        box("visible", "visible", 900),
        box("fits", "auto", 500),
        box("rounding", "auto", 501),
      ]),
    ).toEqual(["tree", "panel"]);
  });
});

describe("shots paneScrollProblems", () => {
  const box = (
    name: string,
    overflowY: string,
    scrollHeight: number,
    inside: number[] = [],
    more: { tag?: string; capped?: boolean; sticky?: boolean } = {},
  ) => ({
    name,
    overflowY,
    scrollHeight,
    clientHeight: 500,
    tag: more.tag ?? "div",
    capped: more.capped ?? false,
    sticky: more.sticky ?? false,
    inside,
  });

  it("passes a pane whose view scrolls in one place", () => {
    const boxes = [
      box("frame", "hidden", 1400),
      box("view", "clip", 500, [0]),
      box("page", "auto", 1400, [1, 0]),
    ];
    expect(paneScrollProblems(boxes, 0)).toEqual([]);
  });

  it("names a scroller inside another (T-36's ticket page: the frame and the page)", () => {
    const boxes = [box("frame", "auto", 1405), box("page", "auto", 1540, [0])];
    expect(paneScrollProblems(boxes, 0)).toEqual(["page scrolls inside frame"]);
  });

  it("lets regions side by side each scroll, as the board's columns do", () => {
    const boxes = [
      box("board", "visible", 500),
      box("todo", "auto", 900, [0]),
      box("doing", "auto", 900, [0]),
    ];
    expect(paneScrollProblems(boxes, 0)).toEqual([]);
  });

  it("leaves out text fields, capped boxes and sticky regions (a PR's file tree)", () => {
    const boxes = [
      box("page", "auto", 1400),
      box("composer", "auto", 900, [0], { tag: "textarea" }),
      box("code", "auto", 900, [0], { capped: true }),
      box("file tree", "auto", 900, [0], { sticky: true }),
    ];
    expect(paneScrollProblems(boxes, 0)).toEqual([]);
  });

  it("still names a scroller inside a sticky region", () => {
    const boxes = [
      box("page", "auto", 1400),
      box("file tree", "auto", 900, [0], { sticky: true }),
      box("folder", "auto", 900, [1, 0]),
    ];
    expect(paneScrollProblems(boxes, 0)).toEqual(["folder scrolls inside file tree"]);
  });

  it("names a view cut off by the frame with nothing to scroll it", () => {
    expect(paneScrollProblems([], 340)).toEqual([
      "the view is 340px taller than its pane and nothing scrolls it",
    ]);
    expect(paneScrollProblems([], 1)).toEqual([]);
  });

  it("names a dialog wider than itself: its buttons scroll off sideways (T-121's Hire)", () => {
    expect(paneScrollProblems([], 0, 747)).toEqual([
      "it is 747px wider than its box and scrolls sideways",
    ]);
    expect(paneScrollProblems([], 0, 1)).toEqual([]);
  });
});
