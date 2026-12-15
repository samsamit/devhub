// @vitest-environment happy-dom
// A message with `from` (not the user's own) renders as a muted, collapsed
// line naming its sender, not as the user's bubble.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { UserMessage } from "./messages.tsx";

afterEach(cleanup);

const item = (from?: string) => ({
  id: "u1",
  at: "2026-01-01T00:00:00Z",
  kind: "user" as const,
  text: "[dev-hub · 1 session reported]\n\n- Fix it: finished",
  attachments: [],
  ...(from ? { from } : {}),
});

describe("a message from someone other than the user", () => {
  it("shows its sender and first line, and opens to the whole text", () => {
    render(<UserMessage item={item("dev-hub")} />);
    expect(screen.getByText("From dev-hub")).toBeTruthy();
    expect(screen.getByText("[dev-hub · 1 session reported]")).toBeTruthy();
    expect(screen.queryByText(/Fix it/)).toBeNull();
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText(/Fix it/)).toBeTruthy();
  });

  it("leaves the user's own message a bubble", () => {
    render(<UserMessage item={item()} />);
    expect(screen.queryByText(/^From /)).toBeNull();
    expect(screen.getByText(/Fix it/)).toBeTruthy();
  });
});
