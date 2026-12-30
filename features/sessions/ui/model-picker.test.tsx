// @vitest-environment happy-dom
// The model and effort button in the composer bar: names what is in use,
// opens one menu for both, and answers the "Choose effort" command.

import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Composer } from "./chat/Composer.tsx";
import type { Catalog } from "./data.ts";
import { focusPane } from "@dev-hub/core/client";
import { ModelPicker, pickerRequest } from "./ModelPicker.tsx";

const catalog: Catalog = {
  commands: [],
  models: [
    {
      value: "default",
      resolvedModel: "claude-opus-5-5",
      displayName: "Default (recommended)",
      description: "Opus 5.5 · Best for everyday tasks",
      efforts: ["low", "medium", "high", "xhigh", "max"],
    },
    {
      value: "sonnet",
      resolvedModel: "claude-sonnet-5-5",
      displayName: "Sonnet",
      description: "Sonnet 5.5 · Efficient",
      efforts: ["low", "medium", "high"],
    },
  ],
  defaults: { model: "claude-opus-5-5", effort: "high" },
};

/** What sessions.commands answers now. */
const served = vi.hoisted(() => ({ catalog: undefined as unknown }));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string) => {
      if (name === "sessions.commands") return served.catalog;
      if (name === "sessions.applied")
        return { applied: { model: "claude-sonnet-5-5", effort: "max" } };
      throw new Error(`unexpected verb ${name}`);
    },
    focusPane: vi.fn(),
  };
});

beforeEach(() => void (served.catalog = catalog));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const button = () => screen.getByRole("button", { name: /^Model and effort/ });

function renderPicker(props: Partial<Parameters<typeof ModelPicker>[0]> = {}) {
  const onChange = vi.fn();
  render(
    <TooltipProvider>
      <ModelPicker
        projectId={`p-${Math.random()}`}
        model={null}
        effort={null}
        onChange={onChange}
        pane="center"
        {...props}
      />
    </TooltipProvider>,
  );
  return { onChange };
}

const openMenu = () => {
  fireEvent.pointerDown(button(), { button: 0, ctrlKey: false, pointerType: "mouse" });
};

describe("ModelPicker", () => {
  it("names the model and effort Claude Code applies, never 'default'", async () => {
    renderPicker();
    await waitFor(() => expect(button().textContent).toBe("Opus 5.5 · High"));
    expect(button().getAttribute("aria-label")).toBe(
      "Model and effort: Model: Opus 5.5 (from your Claude Code settings). " +
        "Effort: High (from your Claude Code settings)",
    );
    expect(button().textContent?.toLowerCase()).not.toContain("default");
  });

  it("names the session's own choice", async () => {
    renderPicker({ model: "sonnet", effort: "low" });
    await waitFor(() => expect(button().textContent).toBe("Sonnet 5.5 · Low"));
  });

  it("changes model and effort from one menu", async () => {
    const { onChange } = renderPicker();
    await waitFor(() => expect(button().textContent).toBe("Opus 5.5 · High"));
    openMenu();
    const sonnet = await screen.findByRole("menuitemradio", { name: /Sonnet 5\.5/ });
    expect(screen.getAllByRole("menuitemradio", { name: /^Medium$/ })).toHaveLength(1);
    fireEvent.click(sonnet);
    expect(onChange).toHaveBeenCalledWith({ model: "sonnet" });
    openMenu();
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /^Medium$/ }));
    expect(onChange).toHaveBeenCalledWith({ effort: "medium" });
  });

  it("lists what an updated claude offers when it is opened again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    renderPicker();
    await waitFor(() => expect(button().textContent).toBe("Opus 5.5 · High"));
    const [own, sonnet] = catalog.models;
    served.catalog = {
      ...catalog,
      models: [own, { ...sonnet!, resolvedModel: "claude-sonnet-5-6" }],
    };
    // Past the time a list counts as fresh.
    vi.setSystemTime(Date.now() + 60_000);
    openMenu();
    expect(await screen.findByRole("menuitemradio", { name: /Sonnet 5\.6/ })).toBeTruthy();
  });

  it("goes back to the Claude Code setting from the first row of each list", async () => {
    const { onChange } = renderPicker({ model: "sonnet", effort: "low" });
    await waitFor(() => expect(button().textContent).toBe("Sonnet 5.5 · Low"));
    openMenu();
    await screen.findByRole("menu");
    const rows = [...document.querySelectorAll('[role="menuitemradio"][data-list]')].filter(
      (r, i, all) =>
        i === 0 || r.getAttribute("data-list") !== all[i - 1]!.getAttribute("data-list"),
    );
    expect(rows.map((r) => r.textContent)).toEqual([
      "Opus 5.5Your Claude Code setting",
      // Claude Code's effort was reported for its own model, not Sonnet's.
      "Set by Claude CodeClaude Code picks for this model",
    ]);
    fireEvent.click(rows[0] as HTMLElement);
    expect(onChange).toHaveBeenCalledWith({ model: null });
  });

  it("names what a running session reports it runs on", async () => {
    renderPicker({ session: { id: "s1", model: null, effort: null, status: "idle" } });
    await waitFor(() => expect(button().textContent).toBe("Sonnet 5.5 · Max"));
  });

  it("opens on the model list for Choose model, and gives focus back to the message box", async () => {
    vi.mocked(focusPane).mockClear();
    renderPicker({ model: "sonnet" });
    await waitFor(() => expect(button().textContent).toContain("Sonnet 5.5"));
    act(() => pickerRequest.set({ pane: "center", which: "model" }));
    const sonnet = await screen.findByRole("menuitemradio", { name: /Efficient/ });
    await waitFor(() => expect(document.activeElement).toBe(sonnet));
    fireEvent.keyDown(sonnet, { key: "Escape" });
    await waitFor(() => expect(focusPane).toHaveBeenCalledWith("center"));
  });

  it("opens on the effort list for the Choose effort command", async () => {
    renderPicker({ effort: "low" });
    await waitFor(() => expect(button().textContent).toBe("Opus 5.5 · Low"));
    act(() => pickerRequest.set({ pane: "center", which: "effort" }));
    const low = await screen.findByRole("menuitemradio", { name: /^Low$/ });
    await waitFor(() => expect(document.activeElement).toBe(low));
  });
});

describe("Composer hints", () => {
  it("keeps the keys behind an info button, reachable by keyboard", async () => {
    render(
      <TooltipProvider delayDuration={0}>
        <Composer onSend={() => {}} loadCommands={async () => []} />
      </TooltipProvider>,
    );
    expect(document.body.textContent).not.toContain("Shift+Enter");
    const info = screen.getByRole("button", { name: "Keys in the message box" });
    act(() => info.focus());
    await waitFor(() =>
      expect(screen.getByRole("tooltip").textContent).toContain("Shift+Enter adds a new line"),
    );
    expect(screen.getByRole("tooltip").textContent).toContain("/ for commands and skills");
    expect(screen.getByRole("tooltip").textContent).not.toContain("@ for files");
  });
});
