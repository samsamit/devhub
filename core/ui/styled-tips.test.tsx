// @vitest-environment happy-dom
// A styled tooltip or hover card is its trigger's only tooltip (T-120): a row's native
// `title` would otherwise show on the trigger inside it as well, so the trigger carries an
// empty one, which ends the inheritance and leaves the accessible name alone.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { HoverCard, HoverCardTrigger, Tooltip, TooltipProvider, TooltipTrigger } from "./index.ts";

afterEach(cleanup);

it("keeps a row's native title off a hover card's and a tooltip's trigger, names intact", () => {
  render(
    <TooltipProvider>
      <div title="T-9 Checkout">
        <HoverCard>
          <HoverCardTrigger asChild>
            <a href="https://example.com/acme/pull/1" aria-label="Open pull request #1">
              #1
            </a>
          </HoverCardTrigger>
        </HoverCard>
        <Tooltip>
          <TooltipTrigger aria-label="Copy the path">Copy</TooltipTrigger>
        </Tooltip>
      </div>
    </TooltipProvider>,
  );
  for (const el of [
    screen.getByRole("link", { name: "Open pull request #1" }),
    screen.getByRole("button", { name: "Copy the path" }),
  ]) {
    // The nearest title is the trigger's own empty one, so the browser shows none.
    expect(el.closest("[title]")).toBe(el);
    expect(el.getAttribute("title")).toBe("");
  }
});
