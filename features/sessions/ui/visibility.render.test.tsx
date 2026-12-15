// @vitest-environment happy-dom
// The context meter in the composer: a ring, exact counts on hover.

import { TooltipProvider } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { SessionSummary } from "../chat.ts";
import { ContextMeter } from "./visibility.tsx";

afterEach(cleanup);

const show = (context: SessionSummary["context"]) =>
  render(
    <TooltipProvider>
      <ContextMeter context={context} />
    </TooltipProvider>,
  );

describe("ContextMeter", () => {
  it("is hidden before the first reading", () => {
    show(null);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("draws a ring with the percent and shows the counts on focus", async () => {
    show({ usedTokens: 41_000, maxTokens: 200_000 });
    const ring = screen.getByRole("progressbar");
    expect(ring.getAttribute("aria-valuenow")).toBe("21");
    const trigger = screen.getByRole("button", { name: "Context 21% used" });
    expect(trigger.className).not.toContain("text-status-warning");
    fireEvent.focus(trigger);
    const tip = await screen.findAllByText(/41k of 200k tokens/);
    expect(tip.length).toBeGreaterThan(0);
    expect(screen.getAllByText(/21% of the context window/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Claude Code compacts the conversation/).length).toBeGreaterThan(0);
  });

  it("turns amber at 80% or more, not at 79%", () => {
    show({ usedTokens: 158_000, maxTokens: 200_000 });
    const calm = screen.getByRole("button", { name: "Context 79% used" });
    expect(calm.className).not.toContain("text-status-warning");
    cleanup();
    show({ usedTokens: 160_000, maxTokens: 200_000 });
    const trigger = screen.getByRole("button", { name: "Context 80% used, near the limit" });
    expect(trigger.className).toContain("text-status-warning");
  });

  it("fills the ring at most once past the window size", () => {
    show({ usedTokens: 230_000, maxTokens: 200_000 });
    expect(screen.getByRole("button", { name: /Context 115% used/ })).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
  });
});
