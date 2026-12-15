// @vitest-environment happy-dom
// A saved view of an outside session whose Claude Code transcript is gone:
// an empty state that says so, with Close and a way to the session list.

import { layoutStore } from "@dev-hub/core/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ExternalView } from "./ExternalView.tsx";

const hub = vi.hoisted(() => ({ message: "" }));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return { ...real, callVerb: () => Promise.reject(new Error(hub.message)) };
});

afterEach(() => {
  cleanup();
  layoutStore.closeView("center");
});

const show = () => {
  const params = { projectId: "p1", claudeSessionId: "abc" };
  layoutStore.openView({ kind: "sessions.external", params }, "center");
  render(<ExternalView params={params} pane="center" />);
};

describe("ExternalView", () => {
  it("says the transcript is gone, and Close drops the view", async () => {
    hub.message = 'there is no Claude Code session "abc" in the project\'s folder';
    show();
    expect(await screen.findByText("This session's transcript is gone")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show sessions" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(layoutStore.getState().views.center).toBeNull();
  });

  it("keeps Retry for a failure that may pass", async () => {
    hub.message = "Can't reach the dev-hub server. Is it running?";
    show();
    expect(await screen.findByText("Couldn't read this session")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
