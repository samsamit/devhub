// @vitest-environment happy-dom
// T-60: a step back to a view puts its scroller where it was; a new open doesn't.

import { layoutStore, openView, paneBack, paneForward } from "@dev-hub/core/client";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it } from "vite-plus/test";
import { scrollerIn } from "./focus.ts";
import { savedScroll, useScrollMemory } from "./scroll-memory.ts";

afterEach(cleanup);

const frames = () => new Promise<void>((r) => setTimeout(r, 60));

function View({ viewKey }: { viewKey: string }) {
  const box = useRef<HTMLDivElement>(null);
  useScrollMemory("center", viewKey, box);
  return (
    <div ref={box} data-pane-view>
      <div data-scroller style={{ overflowY: "auto" }} />
    </div>
  );
}

/** The scroller as tall content in a short box. */
function scroller() {
  const el = document.querySelector<HTMLElement>("[data-scroller]")!;
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: 1000 });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 100 });
  return el;
}

it("restores a view's position on a step back, and not on a new open", async () => {
  const key = () => JSON.stringify(layoutStore.getState().views.center);
  act(() => openView({ kind: "note", params: { id: "a" } }));
  const { rerender } = render(<View viewKey={key()} />);
  const el = scroller();
  el.scrollTop = 300;
  el.dispatchEvent(new Event("scroll"));
  expect(savedScroll("center", key())).toBe(300);

  act(() => openView({ kind: "note", params: { id: "b" } }));
  rerender(<View viewKey={key()} />);
  const b = scroller();
  b.scrollTop = 0;
  await frames();
  expect(b.scrollTop).toBe(0);

  act(() => paneBack("center"));
  rerender(<View viewKey={key()} />);
  scroller().scrollTop = 0;
  await frames();
  expect(scroller().scrollTop).toBe(300);

  // Left at its end, a view keeps its own default (a transcript follows what arrives).
  const end = scroller();
  end.scrollTop = 900;
  end.dispatchEvent(new Event("scroll"));
  expect(savedScroll("center", key())).toBeUndefined();
  act(() => paneForward("center"));
});

it("takes a view's marked region for its scroller, and no other when that one doesn't scroll", () => {
  const box = document.createElement("div");
  box.innerHTML = `<div data-tree style="overflow-y: auto"></div>
    <div data-main-region><div data-scroller style="overflow-y: auto"></div></div>`;
  document.body.append(box);
  const tree = box.querySelector("[data-tree]")!;
  Object.defineProperty(tree, "scrollHeight", { value: 1000 });
  Object.defineProperty(tree, "clientHeight", { value: 100 });
  expect(scrollerIn(box)).toBeUndefined();
  const file = scroller();
  expect(scrollerIn(box)).toBe(file);
  box.remove();
});
