// @vitest-environment happy-dom
// A window follows the appearance (docs/specs/appearance.md 6): each
// hub.appearance event applies, a reconnect and the start catch up, and
// system mode follows the computer.

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { DEFAULT_APPEARANCE } from "../appearance/document.ts";
import type { HubListener } from "./shared-events.ts";

const hub = vi.hoisted(() => ({
  listener: undefined as HubListener | undefined,
  calls: 0,
  revision: 0,
}));
vi.mock("./shared-events.ts", () => ({
  listenToHub: (l: HubListener) => {
    hub.listener = l;
    return () => {};
  },
}));
vi.mock("./call-verb.ts", () => ({
  callVerb: async () => {
    hub.calls++;
    return {
      revision: hub.revision,
      appearance: { ...DEFAULT_APPEARANCE, radius: 1 },
      by: { kind: "agent", session: null },
      at: "",
    };
  },
}));

const { followAppearance, latestAppearance, startAppearance, appearanceVersion } =
  await import("./appearance.ts");

const style = () => document.getElementById("dh-appearance")?.textContent ?? "";
const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  document.documentElement.className = "";
});

describe("following the appearance", () => {
  it("catches up at once, applies each event, and catches up on a reconnect", async () => {
    followAppearance();
    await flush();
    expect(hub.calls).toBe(1);
    expect(style()).toContain("--radius: 1rem;");

    const event = {
      type: "hub.appearance",
      revision: 2,
      appearance: { ...DEFAULT_APPEARANCE, mode: "dark", radius: 0.5 },
      by: { kind: "agent", session: "s-1" },
      at: "2026-12-07T10:00:00.000Z",
    };
    hub.listener!.onEvent(event);
    expect(style()).toContain("--radius: 0.5rem;");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(latestAppearance.get()).toMatchObject({ revision: 2, by: { kind: "agent" } });

    // A reconnect that finds what is in force already changes nothing on screen.
    hub.listener!.onEvent({ ...event, appearance: { ...DEFAULT_APPEARANCE, radius: 1 } });
    const version = appearanceVersion.get();
    hub.listener!.onReconnect!();
    await flush();
    expect(hub.calls).toBe(2);
    expect(appearanceVersion.get()).toBe(version);
  });

  it("follows the computer's dark setting in system mode", () => {
    let dark = false;
    const listeners: (() => void)[] = [];
    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return dark;
      },
      addEventListener: (_: string, l: () => void) => listeners.push(l),
    }));
    document.documentElement.style.setProperty("--dh-mode", "system");
    startAppearance();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    dark = true;
    for (const l of listeners) l();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe("a change missed while the socket was down", () => {
  it("is told on the reconnect's catch-up, as a heard one", async () => {
    // The catch-up's answer (revision via callVerb's mock: by-less default) is newer than heard.
    hub.listener!.onEvent({
      type: "hub.appearance",
      revision: 1,
      appearance: DEFAULT_APPEARANCE,
      by: { kind: "person" },
      at: "",
    });
    latestAppearance.set(null);
    hub.revision = 2;
    hub.listener!.onReconnect!();
    await flush();
    expect(latestAppearance.get()).toMatchObject({ revision: 2, by: { kind: "agent" } });
  });
});
