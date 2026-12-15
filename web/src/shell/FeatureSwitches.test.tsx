// @vitest-environment happy-dom
// Settings' Features page: a feature an enabled one needs is locked on, and
// a switch applies at once, never asking for a restart.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { FeatureSwitch } from "@dev-hub/core/client";
import { FeatureSwitches } from "./FeatureSwitches.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sw = (name: string, enabled: boolean, requires: string[] = []): FeatureSwitch => ({
  name,
  description: `The ${name} feature, as the lead reads it.`,
  summary: `The ${name} feature.`,
  requires,
  enabled,
});

function serve(features: FeatureSwitch[]) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("hub.setFeature")) {
      const { name, on } = JSON.parse(init?.body as string) as { name: string; on: boolean };
      features = features.map((f) =>
        f.name === name || (on && features.find((x) => x.name === name)?.requires.includes(f.name))
          ? { ...f, enabled: on }
          : f,
      );
    }
    return Response.json({ ok: true, output: { features, changed: [] } });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it("locks a feature an enabled one needs, and names it", async () => {
  serve([sw("base", true), sw("top", true, ["base"])]);
  render(<FeatureSwitches />);
  const base = await screen.findByRole("switch", { name: "Base" });
  expect(base.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/Needed by Top: turn that off first/)).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Top" }).hasAttribute("disabled")).toBe(false);
});

it("applies a switch at once, showing Applying… meanwhile and never asking for a restart", async () => {
  const fetch = serve([sw("base", false), sw("top", false, ["base"])]);
  render(<FeatureSwitches />);
  const top = await screen.findByRole("switch", { name: "Top" });
  fireEvent.click(top);
  expect(await screen.findByText("Applying…")).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Base" }).hasAttribute("disabled")).toBe(true);
  await waitFor(() => expect(screen.queryByText("Applying…")).toBeNull());
  expect(screen.getByRole("switch", { name: "Top" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByText(/restart/i)).toBeNull();
  expect(fetch).toHaveBeenCalledWith("/api/verbs/hub.setFeature", expect.anything());
});

it("shows people the one-line summary and names features alike everywhere", async () => {
  serve([sw("base", true), sw("top", true, ["base"])]);
  render(<FeatureSwitches />);
  expect(await screen.findByText("The top feature.")).toBeTruthy();
  expect(screen.queryByText(/as the lead reads it/)).toBeNull();
  expect(screen.getByText(/Needs Base\./)).toBeTruthy();
});

it("names what a feature needs in the list's order", async () => {
  serve([
    sw("projects", true),
    sw("sessions", true),
    sw("library", true, ["sessions", "projects"]),
  ]);
  render(<FeatureSwitches />);
  expect(await screen.findByText(/Needs Projects, Sessions\./)).toBeTruthy();
});
