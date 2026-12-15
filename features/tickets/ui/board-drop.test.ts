// @vitest-environment happy-dom
import type { Collision, CollisionDescriptor } from "@dnd-kit/core";
import { describe, expect, it } from "vite-plus/test";
import { deepestUnderPointer, dropOutcome, showsWords } from "./board-drop.ts";

type Args = Parameters<typeof deepestUnderPointer>[0];

const rect = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

function detect(
  pointer: { x: number; y: number } | null,
  boxes: Record<string, ReturnType<typeof rect>>,
) {
  const droppableRects = new Map(Object.entries(boxes));
  return deepestUnderPointer({
    pointerCoordinates: pointer,
    droppableRects,
    droppableContainers: Object.keys(boxes).map((id) => ({ id, disabled: false })),
    collisionRect: rect(0, 0, 10, 10),
    active: { id: "a" },
  } as unknown as Args) as (Collision | CollisionDescriptor)[];
}

describe("the board's drop target", () => {
  const boxes = {
    group: rect(0, 0, 400, 400),
    inner: rect(10, 10, 100, 100),
    side: rect(200, 10, 100, 100),
  };

  it("is the smallest box under the pointer", () => {
    expect(detect({ x: 20, y: 20 }, boxes).map((c) => c.id)).toEqual(["inner"]);
  });

  it("is the one box under the pointer, never a neighbour when it is over none", () => {
    expect(detect({ x: 250, y: 50 }, boxes).map((c) => c.id)).toEqual(["side"]);
    expect(detect({ x: 150, y: 300 }, boxes).map((c) => c.id)).toEqual(["group"]);
    expect(detect({ x: 500, y: 500 }, boxes)).toEqual([]);
    expect(detect(null, boxes)).toEqual([]);
  });
});

describe("the board's drop target under a scroller", () => {
  it("is none where a scroller cuts the box off", () => {
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    const el = document.createElement("div");
    scroller.append(el);
    document.body.append(scroller);
    scroller.getBoundingClientRect = () => rect(0, 0, 100, 100) as DOMRect;
    const args = (y: number) =>
      ({
        pointerCoordinates: { x: 10, y },
        droppableRects: new Map([["tall", rect(0, 0, 100, 500)]]),
        droppableContainers: [{ id: "tall", disabled: false, node: { current: el } }],
        collisionRect: rect(0, 0, 10, 10),
        active: { id: "a" },
      }) as unknown as Parameters<typeof deepestUnderPointer>[0];
    expect(deepestUnderPointer(args(50)).map((c) => c.id)).toEqual(["tall"]);
    expect(deepestUnderPointer(args(300))).toEqual([]);
  });
});

describe("what a drop says", () => {
  const label = (s: string) => s.toUpperCase();
  const at = (key: string, under: string | null) => () => ({ key, under });

  it("says the state it sets, and where the card would show when that is another list", () => {
    const over = { state: "review", key: "Work/Review", label: "Review" };
    expect(dropOutcome(over, at("Work/Review", "Work / Review"), label)).toEqual({
      refused: false,
      text: "Sets REVIEW",
    });
    expect(dropOutcome(over, at("Triage/Linked", "Triage / Linked"), label).text).toBe(
      "Sets REVIEW; it shows under Triage / Linked",
    );
    expect(dropOutcome(over, () => false, label).text).toBe("Sets REVIEW; it's off the board");
  });

  it("gives the refusal's reason in words and never asks where the card would show", () => {
    const shows = () => {
      throw new Error("asked");
    };
    expect(dropOutcome({ state: null, refuse: "Two states fit." }, shows, label)).toEqual({
      refused: true,
      text: "Two states fit.",
    });
    expect(dropOutcome({ state: null }, shows, label).refused).toBe(true);
  });

  it("stays quiet under nothing named, and compares the state's label when no list was dropped on", () => {
    expect(showsWords({ key: "a", under: null }, { label: "Doing" })).toBeNull();
    expect(showsWords({ key: "a", under: "Doing" }, { label: "Doing" })).toBeNull();
    expect(showsWords({ key: "a", under: "Triage" }, { label: "Doing" })).toBe(
      "it shows under Triage",
    );
  });
});
