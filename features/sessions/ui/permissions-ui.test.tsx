// @vitest-environment happy-dom
// Settings → Permissions on faked verbs (docs/specs/start-mode.md 3): it shows
// the start mode, sets it through sessions.setStartMode, follows the
// sessions.startMode event, and says what Claude Code's own default is. Under
// it, the switch for resuming after a restart (docs/specs/restart-resume.md 2).

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { optionsOf, pickOption } from "@dev-hub/core/ui/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const hub = vi.hoisted(() => ({
  mode: "default",
  resume: false,
  claudeDefault: null as string | null,
  calls: [] as [string, unknown][],
  fail: undefined as string | undefined,
  listeners: new Set<(e: unknown) => void>(),
  onEvent(e: unknown) {
    for (const listener of this.listeners) listener(e);
  },
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: Record<string, unknown>) => {
      hub.calls.push([name, input]);
      if (name === "sessions.startMode")
        return { mode: hub.mode, claudeDefault: hub.claudeDefault };
      if (name === "sessions.restartResume") return { on: hub.resume };
      if (name === "sessions.setRestartResume") {
        if (hub.fail) throw new Error(hub.fail);
        hub.resume = input.on === true;
        return { on: hub.resume };
      }
      if (name === "sessions.setStartMode") {
        if (hub.fail) throw new Error(hub.fail);
        hub.mode = String(input.mode);
        return { mode: hub.mode };
      }
      return {};
    },
    // Every listener hears the event, as the hub's socket does.
    listenToHub: (o: { onEvent: (e: unknown) => void }) => {
      hub.listeners.add(o.onEvent);
      return () => hub.listeners.delete(o.onEvent);
    },
  };
});

const { PermissionsSettings } = await import("./PermissionsSettings.tsx");

beforeEach(() => {
  hub.mode = "default";
  hub.resume = false;
  hub.claudeDefault = null;
  hub.calls = [];
  hub.fail = undefined;
});
afterEach(cleanup);

const select = () => screen.getByRole("combobox", { name: "New sessions start in" });

describe("Settings → Permissions", () => {
  it("offers default, plan and auto, and sets the one picked", async () => {
    render(<PermissionsSettings />);
    await waitFor(() => expect(select().textContent).toBe("Ask before edits"));
    expect(optionsOf(select())).toEqual(["Ask before edits", "Plan only", "Auto"]);
    pickOption(select(), "Auto");
    await waitFor(() => expect(select().textContent).toBe("Auto"));
    expect(hub.calls).toContainEqual(["sessions.setStartMode", { mode: "auto" }]);
    // Auto: the hint about the classifier's notes.
    expect(screen.getByText(/classifier reads the/)).toBeTruthy();
  });

  it("names Claude Code's own default without using it", async () => {
    hub.claudeDefault = "acceptEdits";
    render(<PermissionsSettings />);
    expect(
      await screen.findByText("Claude Code's own default: Accept edits (dev-hub doesn't use it)."),
    ).toBeTruthy();
    expect(select().textContent).toBe("Ask before edits");
  });

  it("follows a change made elsewhere, and shows a refused one", async () => {
    render(<PermissionsSettings />);
    await waitFor(() => expect(select().textContent).toBe("Ask before edits"));
    act(() => hub.onEvent({ type: "sessions.startMode", mode: "plan" }));
    expect(select().textContent).toBe("Plan only");
    hub.fail = "agents can't call sessions.setStartMode";
    pickOption(select(), "Auto");
    expect((await screen.findByRole("alert")).textContent).toMatch(/agents can't/);
  });

  it("turns resuming after a restart on, follows a change made elsewhere, and shows a refusal", async () => {
    render(<PermissionsSettings />);
    const toggle = await screen.findByRole("switch", { name: "Resume work after a restart" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(hub.calls).toContainEqual(["sessions.setRestartResume", { on: true }]);
    act(() => hub.onEvent({ type: "sessions.restartResume", on: false }));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    hub.fail = "agents can't call sessions.setRestartResume";
    fireEvent.click(toggle);
    expect((await screen.findByRole("alert")).textContent).toMatch(/agents can't/);
  });
});
