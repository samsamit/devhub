// @vitest-environment happy-dom
// Settings → Compaction on faked verbs (T-100): it shows the settings, the
// switch turns compaction off through sessions.setIdleCompaction and hides
// its numbers, and a slider's key press saves its new value.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const hub = vi.hoisted(() => ({
  settings: { on: true, idleMinutes: 50, minTokens: 120_000 },
  calls: [] as [string, unknown][],
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: Record<string, unknown>) => {
      hub.calls.push([name, input]);
      if (name === "sessions.setIdleCompaction") hub.settings = { ...hub.settings, ...input };
      return { settings: hub.settings };
    },
    listenToHub: () => () => undefined,
  };
});

const { CompactionSettings } = await import("./CompactionSettings.tsx");

beforeEach(() => {
  hub.settings = { on: true, idleMinutes: 50, minTokens: 120_000 };
  hub.calls = [];
});
afterEach(cleanup);

describe("Settings → Compaction", () => {
  it("shows the settings and saves a slider's new value", async () => {
    render(<CompactionSettings />);
    await waitFor(() => expect(screen.getByText("50 min")).toBeTruthy());
    expect(screen.getByText("120k tokens")).toBeTruthy();
    const [minutes] = screen.getAllByRole("slider");
    expect(minutes!.getAttribute("aria-valuetext")).toBe("50 min");
    fireEvent.keyDown(minutes!, { key: "ArrowLeft" });
    await waitFor(() =>
      expect(hub.calls).toContainEqual(["sessions.setIdleCompaction", { idleMinutes: 45 }]),
    );
    await waitFor(() => expect(screen.getByText("45 min")).toBeTruthy());
  });

  it("turns off with the switch, and its numbers go", async () => {
    render(<CompactionSettings />);
    const toggle = await screen.findByRole("switch", { name: "Compact idle agent sessions" });
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.queryByText("50 min")).toBeNull());
    expect(hub.calls).toContainEqual(["sessions.setIdleCompaction", { on: false }]);
  });
});
