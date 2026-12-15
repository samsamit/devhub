// @vitest-environment happy-dom
// Settings → Appearance (docs/specs/appearance.md 8): edits are a draft shown
// in the preview, Save sends the whole document against the revision read,
// Discard and Reset go back, and a preset over set colours asks first.

import { DEFAULT_APPEARANCE, type Appearance } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { optionsOf, pickOption } from "@dev-hub/core/ui/testing";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

// The page's live events come through here; a test sends one with `hear`.
const hub = vi.hoisted(() => ({ listeners: [] as ((e: Record<string, unknown>) => void)[] }));
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listenToHub: (l: { onEvent: (e: Record<string, unknown>) => void }) => {
    hub.listeners.push(l.onEvent);
    return () => {};
  },
}));
const hear = (revision: number, appearance: Appearance) =>
  act(() => {
    for (const l of hub.listeners) {
      l({
        type: "hub.appearance",
        revision,
        appearance,
        by: { kind: "agent", session: null },
        at: "",
      });
    }
  });

class QuietSocket {
  addEventListener() {}
  close() {}
}

// The saved appearance is one store per page load: each test loads the page afresh.
let AppearanceSettings: typeof import("./AppearanceSettings.tsx").AppearanceSettings;
beforeEach(async () => {
  vi.stubGlobal("WebSocket", QuietSocket);
  vi.resetModules();
  hub.listeners = [];
  ({ AppearanceSettings } = await import("./AppearanceSettings.tsx"));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function serve(appearance: Appearance = DEFAULT_APPEARANCE, revision = 3) {
  const sent: { verb: string; input: Record<string, unknown> }[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const verb = url.split("/").at(-1)!;
    const input = JSON.parse((init?.body as string) || "{}") as Record<string, unknown>;
    sent.push({ verb, input });
    if (verb === "hub.appearanceHistory") {
      return Response.json({
        ok: true,
        output: {
          revisions: [
            {
              revision,
              at: new Date().toISOString(),
              by: { kind: "agent", session: "s-1" },
              changed: ["mode", "light.primary"],
            },
            {
              revision: revision - 1,
              at: new Date().toISOString(),
              by: { kind: "person" },
              changed: ["radius"],
            },
          ],
        },
      });
    }
    if (verb === "hub.undoAppearance") {
      return Response.json({
        ok: true,
        output: { revision: revision + 1, appearance, changed: true, failing: [] },
      });
    }
    if (verb === "hub.setAppearance") {
      appearance = input.replace as Appearance;
      revision++;
      return Response.json({
        ok: true,
        output: { revision, appearance, changed: true, failing: [] },
      });
    }
    return Response.json({ ok: true, output: { revision, appearance, by: null, at: null } });
  });
  vi.stubGlobal("fetch", fetch);
  return sent;
}

const save = () => screen.getByRole("button", { name: "Save" });

it("keeps an edit as a draft in the preview, and saves the whole document against the revision read", async () => {
  const sent = serve();
  render(<AppearanceSettings />);
  const dark = await screen.findByRole("radio", { name: "Dark" });
  expect(save().hasAttribute("disabled")).toBe(true);
  fireEvent.click(dark);
  expect(screen.getByText(/Unsaved changes/)).toBeTruthy();
  expect(sent.filter((s) => s.verb === "hub.setAppearance")).toHaveLength(0);
  fireEvent.click(save());
  await waitFor(() => expect(screen.getByText("Saved.")).toBeTruthy());
  const call = sent.find((s) => s.verb === "hub.setAppearance")!;
  expect(call.input).toEqual({ replace: { ...DEFAULT_APPEARANCE, mode: "dark" }, revision: 3 });
});

it("undoes, redoes and discards the draft", async () => {
  serve();
  render(<AppearanceSettings />);
  fireEvent.click(await screen.findByRole("radio", { name: "Compact" }));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(save().hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Redo" }));
  expect(save().hasAttribute("disabled")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(save().hasAttribute("disabled")).toBe(true);
});

it("asks before a preset replaces colours you set", async () => {
  serve({ ...DEFAULT_APPEARANCE, light: { primary: "oklch(0.5 0.2 260)" } });
  render(<AppearanceSettings />);
  fireEvent.click(await screen.findByRole("button", { name: /^Green/ }));
  expect(await screen.findByText("Start over from this preset?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use the preset" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^Green/ }).getAttribute("aria-pressed")).toBe(
      "true",
    ),
  );
});

it("warns, in words, about pairs the draft makes hard to read", async () => {
  serve({ ...DEFAULT_APPEARANCE, light: { "muted-foreground": "oklch(0.9 0 0)" } });
  render(<AppearanceSettings />);
  expect(await screen.findByText(/hard to read \(below WCAG AA\)/)).toBeTruthy();
  expect(screen.getByText(/light: muted-foreground on background/)).toBeTruthy();
});

it("shows the error and a retry when it can't read the appearance", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ ok: false, error: "boom" })),
  );
  render(<AppearanceSettings />);
  expect(await screen.findByText(/Couldn.t read the appearance: Boom/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

it("takes a change saved elsewhere into an untouched draft, and names it over an edited one", async () => {
  serve();
  render(<AppearanceSettings />);
  await screen.findByRole("radio", { name: "Dark" });
  hear(4, { ...DEFAULT_APPEARANCE, mode: "dark" });
  expect(screen.getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText("Saved.")).toBeTruthy();
  expect(save().hasAttribute("disabled")).toBe(true);

  fireEvent.click(screen.getByRole("radio", { name: "Compact" }));
  hear(5, { ...DEFAULT_APPEARANCE, mode: "light" });
  expect(screen.getByText("The appearance changed elsewhere")).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(screen.getByRole("radio", { name: "Light" }).getAttribute("aria-checked")).toBe("true");
});

it("names the refusal when a save meets a newer revision", async () => {
  serve();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("hub.setAppearance")
        ? Response.json({ ok: false, error: "the appearance changed since revision 3 (now 4)" })
        : Response.json({
            ok: true,
            output: { revision: 3, appearance: DEFAULT_APPEARANCE, by: null, at: null },
          }),
    ),
  );
  render(<AppearanceSettings />);
  fireEvent.click(await screen.findByRole("radio", { name: "Dark" }));
  fireEvent.click(save());
  expect((await screen.findByRole("alert")).textContent).toMatch(/changed since revision 3/);
});

it("leaves the text size to the browser until one is picked", async () => {
  serve();
  render(<AppearanceSettings />);
  expect(await screen.findByText("Your browser's own size until you pick one.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Use the browser's" })).toBeNull();
});

it("opens All tokens, finds a token by search, and fixes one that doesn't read", async () => {
  const sent = serve({ ...DEFAULT_APPEARANCE, light: { "muted-foreground": "oklch(0.9 0 0)" } });
  render(<AppearanceSettings />);
  fireEvent.click(await screen.findByRole("button", { name: /All tokens/ }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search tokens" }), {
    target: { value: "muted text" },
  });
  const group = screen.getByRole("region", { name: "Quiet" });
  expect(group.textContent).toContain("muted-foreground");
  expect(screen.queryByRole("region", { name: "Code syntax" })).toBeNull();
  // The row's Fix (first) moves it until it reads; the summary's, one per surface, share its name.
  const fixes = screen.getAllByRole("button", { name: "Fix Muted text (light)" });
  expect(fixes.length).toBeGreaterThan(1);
  expect(group.contains(fixes[0]!)).toBe(true);
  fireEvent.click(fixes[0]!);
  await waitFor(() => expect(screen.queryByText(/hard to read/)).toBeNull());
  fireEvent.click(save());
  await waitFor(() => expect(sent.some((s) => s.verb === "hub.setAppearance")).toBe(true));
  const doc = sent.find((s) => s.verb === "hub.setAppearance")!.input.replace as Appearance;
  expect(doc.light["muted-foreground"]).toMatch(/^oklch\(/);
  expect(doc.light["muted-foreground"]).not.toBe("oklch(0.9 0 0)");
});

it("says when no token matches the search", async () => {
  serve();
  render(<AppearanceSettings />);
  fireEvent.click(await screen.findByRole("button", { name: /All tokens/ }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search tokens" }), {
    target: { value: "zzz" },
  });
  expect(screen.getByText(/No token matches/)).toBeTruthy();
});

it("resets a pinned token to auto in both modes as one undo step", async () => {
  serve({
    ...DEFAULT_APPEARANCE,
    light: { ring: "oklch(0.3 0 0)" },
    dark: { ring: "oklch(0.8 0 0)" },
  });
  render(<AppearanceSettings />);
  fireEvent.click(await screen.findByRole("button", { name: /All tokens/ }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search tokens" }), {
    target: { value: "focus ring" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Reset Focus ring to auto" }));
  expect(screen.queryByRole("button", { name: "Reset Focus ring to auto" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByRole("button", { name: "Reset Focus ring to auto" })).toBeTruthy();
  expect(save().hasAttribute("disabled")).toBe(true);
});

it("picks a bundled UI font and an installed code font, and saves both", async () => {
  const sent = serve();
  render(<AppearanceSettings />);
  await screen.findByRole("combobox", { name: "UI font" });
  expect(optionsOf("UI font")).toEqual(
    expect.arrayContaining(["System font", "Inter", "Source Serif 4", "A font on this computer…"]),
  );
  pickOption("UI font", "Inter");
  pickOption("Code font", "A font on this computer…");
  const name = screen.getByRole("textbox", { name: "Code font: family name" });
  fireEvent.change(name, { target: { value: 'Bad"; }' } });
  expect(screen.getByText(/Letters, digits, spaces/)).toBeTruthy();
  fireEvent.change(name, { target: { value: "Menlo" } });
  fireEvent.keyDown(name, { key: "Enter" });
  // happy-dom has no canvas to measure with.
  expect(screen.getByText("Can't check here whether this computer has it.")).toBeTruthy();
  fireEvent.click(save());
  await waitFor(() => expect(sent.some((s) => s.verb === "hub.setAppearance")).toBe(true));
  const doc = sent.find((s) => s.verb === "hub.setAppearance")!.input.replace as Appearance;
  expect(doc.fontSans).toEqual({ kind: "bundled", id: "inter" });
  expect(doc.fontMono).toEqual({ kind: "installed", family: "Menlo" });
});

it("lets headings follow the UI font, or take their own and a weight", async () => {
  const sent = serve();
  render(<AppearanceSettings />);
  await screen.findByRole("combobox", { name: "Heading font" });
  expect(screen.getByRole("combobox", { name: "Heading font" }).textContent).toBe(
    "Same as the UI font",
  );
  pickOption("Heading font", "Source Serif 4");
  fireEvent.click(screen.getByRole("radio", { name: "Bold" }));
  fireEvent.click(save());
  await waitFor(() => expect(sent.some((s) => s.verb === "hub.setAppearance")).toBe(true));
  const doc = sent.find((s) => s.verb === "hub.setAppearance")!.input.replace as Appearance;
  expect(doc).toMatchObject({
    fontHeading: { kind: "bundled", id: "source-serif-4" },
    headingWeight: 700,
  });
});

it("lists the history and goes back to a revision, guarded by the one in force", async () => {
  const sent = serve(DEFAULT_APPEARANCE, 3);
  render(<AppearanceSettings />);
  fireEvent.click(await screen.findByRole("button", { name: "History" }));
  expect(await screen.findByText(/mode, 1 light colour/)).toBeTruthy();
  expect(screen.getByText("In force")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Go back to this (revision 2)" }));
  await waitFor(() => expect(sent.some((s) => s.verb === "hub.undoAppearance")).toBe(true));
  expect(sent.find((s) => s.verb === "hub.undoAppearance")!.input).toEqual({
    revision: 2,
    current: 3,
  });
});

it("says who changed it last, and offers its undo only without a draft open", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        ok: true,
        output: {
          revision: 4,
          appearance: DEFAULT_APPEARANCE,
          by: { kind: "agent", session: "s-2" },
          at: new Date().toISOString(),
        },
      }),
    ),
  );
  render(<AppearanceSettings />);
  expect(await screen.findByText(/Last changed by an agent, just now/)).toBeTruthy();
  const undoIt = screen.getByRole("button", { name: "Undo that change" });
  expect(undoIt.hasAttribute("disabled")).toBe(false);
  fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
  expect(undoIt.hasAttribute("disabled")).toBe(true);
});

it("imports a theme file into the draft, and refuses one it can't read", async () => {
  serve();
  render(<AppearanceSettings />);
  await screen.findByRole("radio", { name: "Dark" });
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const pick = (text: string) =>
    fireEvent.change(input, { target: { files: [new File([text], "theme.json")] } });
  pick(JSON.stringify({ ...DEFAULT_APPEARANCE, mode: "dark", density: "compact" }));
  await waitFor(() =>
    expect(screen.getByRole("radio", { name: "Compact" }).getAttribute("aria-checked")).toBe(
      "true",
    ),
  );
  expect(save().hasAttribute("disabled")).toBe(false);
  pick('{"preset": "neon"}');
  expect(await screen.findByText(/not an appearance dev-hub reads/)).toBeTruthy();
});
