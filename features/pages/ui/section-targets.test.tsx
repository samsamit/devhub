// @vitest-environment happy-dom
// A page's sections as pick targets (page-context.md 4): only while a composer
// picks page sections, only for anchors dev-hub's scanner found, bigger first.

import { startPicking, stopPicking, type PickSession } from "@dev-hub/core/client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { SectionTargets } from "./SectionTargets.tsx";

const page = { id: "pg1", projectId: "p1", title: "Retry plan" };
const html = "<h2>Failures</h2><table><caption>By cause</caption></table>";
const boxes = [
  { anchor: "by-cause", top: 40, left: 0, width: 300, height: 80 },
  { anchor: "failures", top: 0, left: 0, width: 600, height: 400 },
  { anchor: "made-up", top: 0, left: 0, width: 600, height: 400 },
];

function session(accepts = true): PickSession {
  return { accepts: () => accepts, has: () => false, toggle: () => "added" };
}

afterEach(() => {
  act(() => stopPicking());
  cleanup();
});

describe("SectionTargets", () => {
  it("draws nothing outside pick mode", () => {
    render(<SectionTargets page={page} html={html} boxes={boxes} />);
    expect(screen.queryByLabelText("Sections of the page")).toBeNull();
  });

  it("draws a pickable box per known section, bigger first", () => {
    act(() => startPicking(session()));
    render(<SectionTargets page={page} html={html} boxes={boxes} />);
    const targets = screen.getAllByRole("button");
    expect(targets.map((t) => t.getAttribute("aria-label"))).toEqual([
      "Retry plan › Failures",
      "Retry plan › By cause",
    ]);
    expect(JSON.parse(targets[1]!.getAttribute("data-context")!)).toEqual({
      kind: "page-section",
      target: "pg1/by-cause",
      params: { project: "p1" },
      title: "Retry plan › By cause",
    });
    expect(targets[1]!.style.top).toBe("40px");
  });

  it("draws nothing for a composer that doesn't take page sections", () => {
    act(() => startPicking(session(false)));
    render(<SectionTargets page={page} html={html} boxes={boxes} />);
    expect(screen.queryByLabelText("Sections of the page")).toBeNull();
  });
});
