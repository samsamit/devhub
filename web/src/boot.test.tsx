// @vitest-environment happy-dom
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { boot } from "./boot.tsx";
import { Pairing } from "./shell/Pairing.tsx";

/** What a root was asked to render: the screen inside StrictMode, with its props. */
function root() {
  const rendered: ReactElement<{ spent?: boolean }>[] = [];
  return {
    rendered,
    render: (node: ReactNode) => {
      const inner = isValidElement<{ children: ReactNode }>(node) ? node.props.children : node;
      rendered.push(inner as ReactElement<{ spent?: boolean }>);
    },
  };
}

it("shows only the pairing screen to an unpaired browser", async () => {
  const r = root();
  const startApp = vi.fn(async () => {});
  await boot(r, { pairFromLink: async () => undefined, isPaired: async () => false, startApp });
  expect(startApp).not.toHaveBeenCalled();
  expect(r.rendered.map((e) => [e.type, e.props.spent])).toEqual([[Pairing, false]]);
});

it("says the link was spent when the pairing link failed", async () => {
  const r = root();
  const startApp = vi.fn(async () => {});
  await boot(r, { pairFromLink: async () => "spent", isPaired: async () => false, startApp });
  expect(r.rendered[0]?.props.spent).toBe(true);
});

it("starts the app for a paired browser, and shows pairing once the server stops knowing it", async () => {
  const r = root();
  const startApp = vi.fn(async () => {});
  let unpaired = () => {};
  await boot(r, {
    pairFromLink: async () => "paired",
    isPaired: async () => true,
    onUnpaired: (listener) => ((unpaired = listener), () => {}),
    startApp,
  });
  expect(startApp).toHaveBeenCalledOnce();
  expect(r.rendered).toEqual([]);
  unpaired();
  expect(r.rendered.map((e) => e.type)).toEqual([Pairing]);
});
