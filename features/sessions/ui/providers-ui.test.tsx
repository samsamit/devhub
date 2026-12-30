// @vitest-environment happy-dom
// The Claude providers on faked verbs: Settings → Providers lists them on the
// left and shows one's status and form on the right, says as the folder is
// typed which providers it shares sessions with, and refuses Claude's own
// folder spelled out; the composer's picker moves a session (other-folder
// providers off, with why); the sidebar's foot names the default; the
// palette offers "Provider: make … the default"; the sidebar's warning keeps
// only what needs the user. Notifications has a page.

import { closeSettings, getSettings } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { pickOption } from "@dev-hub/core/ui/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "../chat.ts";
import type { ProviderSummary } from "../providers.ts";
import type { AccountState } from "../usage.ts";

const hub = vi.hoisted(() => ({
  account: undefined as unknown,
  providers: [] as unknown[],
  fail: new Map<string, string>(),
  calls: [] as [string, unknown][],
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: Record<string, unknown>) => {
      hub.calls.push([name, input]);
      const failure = hub.fail.get(name) ?? hub.fail.get("*");
      if (failure) throw new Error(failure);
      const list = hub.providers as ProviderSummary[];
      if (name === "sessions.account") return hub.account;
      if (name === "sessions.providers") {
        return { providers: list, autoSwitch: { on: false, threshold: 90, order: [] } };
      }
      if (name === "sessions.setDefaultProvider") {
        return { provider: { ...list.find((p) => p.id === input.id)!, default: true } };
      }
      if (name === "sessions.addProvider") {
        return { provider: { ...list[0], ...input, id: "new", default: false } };
      }
      if (name === "sessions.setProvider") return { session: {} };
      if (name === "sessions.removeProvider") return { id: input.id };
      return { provider: { ...list[0], ...input } };
    },
    listenToHub: () => () => {},
  };
});

const { AccountWarning } = await import("./Account.tsx");
const { ProvidersSettings } = await import("./ProvidersPage.tsx");
const { ProviderFoot, providersPalette } = await import("./ProviderFoot.tsx");
const { ProviderPicker } = await import("./ProviderPicker.tsx");
const { ProviderNote, SessionProviderDot, SessionProviderLabel } =
  await import("./ProviderNote.tsx");
const { NotificationsSettings } = await import("./Notifications.tsx");
const { loadAccount } = await import("./account-data.ts");
const { loadProviders, providersStore } = await import("./providers-data.ts");
const { default: ui } = await import("./index.tsx");

const LATER = new Date(Date.now() + 3 * 3600_000).toISOString();

const reading = (
  utilization: number | null,
  resetsAt: string | null,
  status: "allowed" | "allowed_warning" | "rejected" = "allowed",
  readAt: string | null = new Date().toISOString(),
) => ({ utilization, resetsAt, status, readAt, reset: false });

const state = (patch: Partial<AccountState["account"] & object> = {}): AccountState => ({
  account: {
    email: "dev@example.com",
    organization: "Example Oy",
    subscription: "max",
    apiKeySource: null,
    provider: "firstParty",
    ...patch,
  },
  signedIn: true,
  error: null,
  limits: { fiveHour: reading(42, null), sevenDay: null, scoped: [] },
});

const claude = (patch: Partial<ProviderSummary> = {}): ProviderSummary => ({
  id: "own",
  name: "Claude",
  color: "neutral",
  binary: null,
  directory: null,
  folder: "~/.claude",
  args: {},
  env: {},
  default: true,
  account: state().account,
  signedIn: true,
  path: "/usr/local/bin/claude",
  version: "2.1.332",
  versionNote: null,
  models: [{ value: "sonnet", displayName: "Sonnet", resolvedModel: "claude-sonnet-5-5" }],
  checkedAt: new Date().toISOString(),
  problem: null,
  error: null,
  limits: { fiveHour: reading(42, LATER), sevenDay: null, scoped: [] },
  limitsAt: new Date().toISOString(),
  sessions: 3,
  createdAt: "2026-11-27T09:00:00Z",
  ...patch,
});

const second = (patch: Partial<ProviderSummary> = {}) =>
  claude({
    id: "p2",
    name: "Second",
    color: "info",
    binary: "/home/u/bin/claude-second",
    default: false,
    account: { ...state().account!, email: null, tokenSource: "CLAUDE_CODE_OAUTH_TOKEN" },
    sessions: 0,
    ...patch,
  });

const work = (patch: Partial<ProviderSummary> = {}) =>
  claude({
    id: "w",
    name: "Work",
    color: "success",
    directory: "/home/u/.claude-work",
    folder: "~/.claude-work",
    default: false,
    sessions: 0,
    ...patch,
  });

/** Renders, and lets the providers' (and the default's account) answers land. */
async function show(node: React.ReactNode) {
  const view = render(node);
  await act(async () => loadAccount(true));
  await waitFor(() => expect(providersStore.getState().ids.length).toBe(hub.providers.length));
  return view;
}

const open = (trigger: HTMLElement) =>
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });

beforeEach(() => {
  hub.account = state();
  hub.providers = [claude(), second(), work()];
  hub.fail = new Map();
  hub.calls = [];
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  act(() => closeSettings({ discard: true }));
});

it("registers Providers, Notifications, Permissions, Compaction and MCP servers as settings pages, and the default at the foot", () => {
  expect(ui.settings?.map((p) => [p.id, p.title, p.group])).toEqual([
    ["sessions.account", "Providers", "General"],
    ["sessions.notifications", "Notifications", "General"],
    ["sessions.permissions", "Permissions", "General"],
    ["sessions.compaction", "Compaction", "Agents"],
    ["sessions.mcp", "MCP servers", "Agents"],
  ]);
  expect(ui.sidebarFoot?.map((r) => r.id)).toEqual(["sessions.defaultProvider"]);
  expect(ui.projectSettings?.map((p) => [p.id, p.title])).toEqual([
    ["sessions.mcp", "MCP servers"],
  ]);
  expect(ui.palette?.map((p) => p.id)).toContain("sessions.providers");
});

describe("Settings → Providers", () => {
  it("lists the providers with their status, and shows the first one's", async () => {
    await show(<ProvidersSettings />);
    const list = screen.getByRole("list", { name: "Claude providers" });
    expect(list.textContent).toContain("Claude");
    expect(list.textContent).toContain("Default");
    expect(list.textContent).toContain("Signed in with CLAUDE_CODE_OAUTH_TOKEN");
    const status = screen.getByRole("region", { name: "Claude's status" });
    expect(status.textContent).toContain("dev@example.com");
    expect(status.textContent).toContain("2.1.332");
    expect(status.textContent).toContain("/usr/local/bin/claude");
    expect(status.textContent).toContain("just now");
    expect(screen.getByRole("button", { name: "Remove…" }).hasAttribute("disabled")).toBe(true);
  });

  it("shows each provider's usage bars with their resets, and its age once beside its name", async () => {
    const sevenDay = reading(86, new Date(Date.now() + 50 * 3600_000).toISOString());
    hub.providers = [
      claude({ limits: { fiveHour: reading(42, LATER), sevenDay, scoped: [] } }),
      second({ limits: { fiveHour: null, sevenDay: null, scoped: [] }, limitsAt: null }),
      work({
        limits: {
          fiveHour: reading(99, new Date(Date.now() - 60_000).toISOString()),
          sevenDay: null,
          scoped: [],
        },
      }),
    ];
    await show(<ProvidersSettings />);
    // The store is the module's: wait for this test's providers, not the last test's.
    await screen.findByText("Usage not read yet");
    const bars = screen.getByRole("list", { name: "Claude's usage limits" });
    const meters = within(bars).getAllByRole("progressbar");
    expect(meters.map((m) => m.getAttribute("aria-valuetext"))).toEqual([
      "42% used",
      "86% used, near limit",
    ]);
    // In words beside the amber: colour is never the only signal.
    expect(bars.textContent).toContain("near limit");
    expect(bars.textContent).toMatch(/resets in 2h \d+m · /);
    expect(bars.textContent).toMatch(/resets in 2d [12]h · /);
    // The age shows once, beside the name, not on each window.
    expect(bars.textContent).not.toContain("as of");
    // The pace shows in the foot's card only.
    expect(bars.textContent).not.toContain("Pace");
    const list = screen.getByRole("list", { name: "Claude providers" });
    const claudeRow = within(list).getByRole("button", { name: /^Claude.*Default/ });
    expect(claudeRow.textContent?.match(/as of just now/g)).toHaveLength(1);
    expect(list.textContent).toContain("Usage not read yet");
    const work_ = screen.getByRole("list", { name: "Work's usage limits" });
    expect(work_.textContent).toContain("no new reading yet");
    expect(work_.textContent).not.toContain("99%");
    // A reached limit says so once in its row: in the bar, not again in the status line.
    hub.providers = [
      claude(),
      second({ limits: { fiveHour: reading(100, LATER, "rejected"), sevenDay: null, scoped: [] } }),
    ];
    await act(async () => loadProviders());
    await screen.findByText("limit reached");
    expect(list.textContent).not.toContain("Usage limit reached");
  });

  it("says which providers a folder shares sessions with, as it is typed", async () => {
    await show(<ProvidersSettings />);
    fireEvent.click(screen.getByRole("button", { name: /Add provider/ }));
    const form = screen.getByRole("form", { name: "New provider" });
    expect(form.textContent).toContain(
      "Shares sessions with Claude and Second: sessions can switch between them.",
    );
    fireEvent.change(screen.getByLabelText("Config folder"), {
      target: { value: "~/.claude-work" },
    });
    expect(form.textContent).toContain(
      "Own folder: sessions started on this provider can switch only to providers on " +
        "~/.claude-work. Shares sessions with Work.",
    );
    fireEvent.change(screen.getByLabelText("Config folder"), { target: { value: "~/.claude" } });
    expect(screen.getByRole("alert").textContent).toMatch(/is Claude's own folder: leave/);
  });

  it("adds a provider through the form, with its flags and environment", async () => {
    await show(<ProvidersSettings />);
    fireEvent.click(screen.getByRole("button", { name: /Add provider/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Home" } });
    fireEvent.change(screen.getByLabelText("Binary"), { target: { value: "~/bin/claude-home" } });
    fireEvent.change(screen.getByLabelText("Launch arguments"), {
      target: { value: "--debug --setting x" },
    });
    fireEvent.change(screen.getByLabelText("Environment"), { target: { value: "LANG=fi_FI" } });
    const form = screen.getByRole("form", { name: "New provider" });
    await act(async () => fireEvent.submit(form));
    expect(hub.calls).toContainEqual([
      "sessions.addProvider",
      {
        name: "Home",
        color: "info",
        binary: "~/bin/claude-home",
        directory: null,
        args: { debug: null, setting: "x" },
        env: { LANG: "fi_FI" },
      },
    ]);
  });

  it("warns what happens to a provider's sessions when its folder changes", async () => {
    await show(<ProvidersSettings />);
    fireEvent.change(screen.getByLabelText("Config folder"), {
      target: { value: "~/.claude-other" },
    });
    expect(screen.getByRole("status").textContent).toBe(
      "3 sessions keep their history in ~/.claude. They go on with Second, which uses that folder.",
    );
  });

  it("says a former token account needs a wrapper script", async () => {
    hub.providers = [claude(), second({ problem: "needsBinary", binary: null })];
    await show(<ProvidersSettings />);
    fireEvent.click(screen.getByRole("button", { name: /Second/ }));
    expect(screen.getByRole("region", { name: "Second's status" }).textContent).toMatch(
      /Needs a binary path: .*exec claude "\$@"/,
    );
  });

  it("makes another the default, and removes one after asking", async () => {
    await show(<ProvidersSettings />);
    fireEvent.click(screen.getByRole("button", { name: /^Second/ }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Make default" })));
    expect(hub.calls).toContainEqual(["sessions.setDefaultProvider", { id: "p2" }]);
    fireEvent.click(screen.getByRole("button", { name: /^Work/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    await act(async () =>
      fireEvent.click(await screen.findByRole("button", { name: "Remove provider" })),
    );
    expect(hub.calls).toContainEqual(["sessions.removeProvider", { id: "w" }]);
  });

  it("shows why the providers couldn't be read, with a way to try again", async () => {
    hub.fail.set("sessions.providers", "the host is down");
    render(<ProvidersSettings />);
    expect(await screen.findByText(/the host is down/i)).toBeTruthy();
    hub.fail.clear();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(await screen.findByRole("list", { name: "Claude providers" })).toBeTruthy();
  });
});

describe("the composer's provider picker", () => {
  const session = (patch: Partial<SessionSummary> = {}) =>
    ({
      id: "s1",
      kind: "session",
      claudeSessionId: "c1",
      accountId: "own",
      homeDirectory: null,
      model: null,
      ...patch,
    }) as SessionSummary;
  const act_ = (run: () => Promise<unknown>) => void run();

  it("moves the session to a provider on its folder; another folder's is off, with why", async () => {
    await show(<ProviderPicker session={session()} working={false} act={act_} />);
    open(screen.getByRole("button", { name: /^Provider: Claude/ }));
    const off = await screen.findByRole("menuitemradio", { name: /Work/ });
    expect(off.getAttribute("aria-disabled")).toBe("true");
    expect(off.textContent).toContain(
      "Can't move this session to Work: its history is in ~/.claude and Work keeps sessions " +
        "in ~/.claude-work. To use Work here, clear Work's config folder in Settings → " +
        "Providers so it shares ~/.claude, or start a new session on Work.",
    );
    await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: /Second/ })));
    expect(hub.calls).toContainEqual(["sessions.setProvider", { id: "s1", providerId: "p2" }]);
  });

  it("shows each option's fullest window with its reset", async () => {
    hub.providers = [
      claude(),
      second({
        limits: { fiveHour: reading(10, LATER), sevenDay: reading(91, LATER), scoped: [] },
      }),
    ];
    await show(<ProviderPicker session={session()} working={false} act={act_} />);
    open(screen.getByRole("button", { name: /^Provider: Claude/ }));
    const option = await screen.findByRole("menuitemradio", { name: /Second.*91%/ });
    expect(within(option).getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
      "91% used, near limit",
    );
    expect(option.textContent).toMatch(
      /Second\s*as of just now.*Weekly.*near limit.*91%.*resets in 2h \d+m/,
    );
    expect(option.textContent?.match(/as of/g)).toHaveLength(1);
  });

  it("offers the switch only between turns", async () => {
    await show(<ProviderPicker session={session()} working act={act_} />);
    open(screen.getByRole("button", { name: /^Provider: Claude/ }));
    expect(await screen.findByText("Switch when this turn ends")).toBeTruthy();
    const item = screen.getByRole("menuitemradio", { name: /Second/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });

  it("asks which model when the provider doesn't offer the session's", async () => {
    hub.providers = [
      claude(),
      second({ models: [{ value: "haiku", displayName: "Haiku", resolvedModel: null }] }),
    ];
    await show(
      <ProviderPicker session={session({ model: "sonnet" })} working={false} act={act_} />,
    );
    open(screen.getByRole("button", { name: /^Provider: Claude/ }));
    const sub = await screen.findByRole("menuitem", { name: /Second.*Pick a model/ });
    fireEvent.pointerMove(sub);
    fireEvent.keyDown(sub, { key: "ArrowRight" });
    await act(async () => fireEvent.click(await screen.findByRole("menuitem", { name: "Haiku" })));
    expect(hub.calls).toContainEqual([
      "sessions.setProvider",
      { id: "s1", providerId: "p2", model: "haiku" },
    ]);
  });

  it("shows nothing with one provider; says when no provider uses the session's folder", async () => {
    hub.providers = [claude()];
    const { container } = await show(
      <ProviderPicker session={session()} working={false} act={act_} />,
    );
    expect(container.textContent).toBe("");
    cleanup();
    await show(<ProviderNote session={session({ homeDirectory: "/home/u/.claude-gone" })} />);
    expect(screen.getByRole("status").textContent).toContain(
      "This session's history is in /home/u/.claude-gone, which no provider uses.",
    );
  });
});

describe("each session's own provider (T-15)", () => {
  const session = (patch: Partial<SessionSummary> = {}) =>
    ({
      id: "s1",
      kind: "session",
      parentId: null,
      claudeSessionId: "c1",
      accountId: "p2",
      homeDirectory: null,
      model: null,
      ...patch,
    }) as SessionSummary;

  it("marks a session with its provider's colour, and says when that provider is full", async () => {
    hub.providers = [
      claude({ limits: { fiveHour: reading(100, LATER, "rejected"), sevenDay: null, scoped: [] } }),
      second(),
    ];
    await show(
      <>
        <SessionProviderDot session={session()} />
        <SessionProviderDot session={session({ id: "s2", accountId: "own" })} />
        <SessionProviderLabel session={session({ accountId: "own" })} />
      </>,
    );
    expect(screen.getByTitle("Runs on Second")).toBeTruthy();
    expect(screen.getByTitle("Runs on Claude, at its usage limit")).toBeTruthy();
    // Auto-switch is off here, so nothing can take it: red.
    expect(screen.getByText("· limit reached").className).toContain("text-status-danger");
  });

  it("shows nothing with one provider", async () => {
    hub.providers = [claude()];
    const { container } = await show(
      <>
        <SessionProviderDot session={session({ accountId: "own" })} />
        <SessionProviderLabel session={session({ accountId: "own" })} />
      </>,
    );
    expect(container.textContent).toBe("");
  });
});

describe("the default provider at the sidebar's foot", () => {
  it("shows nothing while there is one provider", async () => {
    hub.providers = [claude()];
    const { container } = await show(<ProviderFoot />);
    expect(container.textContent).toBe("");
  });

  it("names the default with its 5-hour window, and changes it from its menu", async () => {
    await show(<ProviderFoot />);
    open(screen.getByRole("button", { name: /^Default provider: Claude, 5-hour 42% used/ }));
    const own = await screen.findByRole("menuitemradio", { name: /^Claude/ });
    expect(own.textContent).toMatch(/Claude\s*as of just now.*5-hour.*42%/);
    expect(own.textContent?.match(/as of/g)).toHaveLength(1);
    await act(async () =>
      fireEvent.click(await screen.findByRole("menuitemradio", { name: /Second/ })),
    );
    expect(hub.calls).toContainEqual(["sessions.setDefaultProvider", { id: "p2" }]);
  });

  it("shows the default's 5-hour window as a bar, and every provider's in a card on focus", async () => {
    hub.providers = [
      claude({
        limits: { fiveHour: reading(42, LATER), sevenDay: reading(83, LATER), scoped: [] },
      }),
      second({ limits: { fiveHour: null, sevenDay: null, scoped: [] }, limitsAt: null }),
    ];
    await show(<ProviderFoot />);
    const trigger = await screen.findByRole("button", {
      name: "Default provider: Claude, 5-hour 42% used. Change it",
    });
    expect(within(trigger).getByRole("progressbar")).toBeTruthy();
    expect(trigger.textContent).toContain("42%");
    // The card is the foot's only tooltip (T-120).
    expect(trigger.querySelector("[title]:not([title=''])")).toBeNull();
    act(() => trigger.focus());
    const card = await screen.findByRole("region", { name: "Second" });
    expect(card.textContent).toContain("Usage not read yet");
    const own = screen.getByRole("list", { name: "Claude's usage limits" });
    expect(within(own).getAllByRole("progressbar")).toHaveLength(2);
    // Two windows, one age: beside the provider's name in the card.
    expect(own.textContent).not.toContain("as of");
    const heading = screen.getByRole("heading", { name: /^Claude/ });
    expect(heading.textContent).toContain("as of just now");
    expect(card.textContent).not.toContain("as of");
    expect(own.textContent).toContain("Pace: ");
  });

  it("keeps the 5-hour bar beside the words when the week's limit is what blocks (T-104)", async () => {
    hub.providers = [
      claude({
        limits: {
          fiveHour: reading(3, LATER),
          sevenDay: reading(100, LATER, "rejected"),
          scoped: [],
        },
      }),
      second(),
    ];
    await show(<ProviderFoot />);
    const foot = screen.getByRole("button", {
      name: /^New sessions: Claude, 5-hour 3% used, weekly limit reached, back at /,
    });
    expect(within(foot).getByRole("progressbar").getAttribute("aria-valuetext")).toBe("3% used");
    expect(foot.textContent).toMatch(/3%.*weekly limit reached, back at/);
  });

  it("opens Providers from Manage providers, and the palette makes another the default", async () => {
    let titles: string[] = [];
    function Probe() {
      titles = providersPalette.useItems().map((i) => i.title);
      return null;
    }
    await show(
      <>
        <ProviderFoot />
        <Probe />
      </>,
    );
    expect(titles).toEqual([
      "Provider: make Second the default",
      "Provider: make Work the default",
    ]);
    const foot = screen.getByRole("button", { name: /^Default provider/ });
    // Drawn as the sidebar's one row, so it lines up with the others (T-1).
    expect(foot.dataset.slot).toBe("sidebar-button");
    open(foot);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Manage providers…" }));
    expect(getSettings()).toMatchObject({ open: true, page: "sessions.account" });
  });
});

describe("the sidebar's warning", () => {
  it("keeps quiet while the default is fine", async () => {
    const { container } = await show(<AccountWarning />);
    expect(container.textContent).toBe("");
  });

  it("keeps the API-key warning, and opens Providers from it", async () => {
    hub.account = state({ apiKeySource: "ANTHROPIC_API_KEY" });
    await show(<AccountWarning />);
    fireEvent.click(screen.getByRole("button", { name: /Using an API key/ }));
    expect(getSettings()).toEqual({ open: true, page: "sessions.account", item: undefined });
  });

  it("says when claude isn't signed in or a limit is reached, naming the default", async () => {
    hub.account = {
      ...state(),
      account: null,
      signedIn: false,
      limits: { fiveHour: reading(100, null, "rejected"), sevenDay: null, scoped: [] },
    };
    await show(<AccountWarning />);
    // Drawn as the sidebar's one row, so it lines up with the others (T-1); its icon in its tone.
    const warning = screen.getByRole("button", { name: "Claude: Claude Code isn't signed in." });
    expect(warning.dataset.slot).toBe("sidebar-button");
    expect(warning.className).toContain("text-status-warning");
    expect(warning.querySelector("svg")!.getAttribute("class")).toContain("text-current");
    expect(screen.getByRole("button", { name: "Claude: Usage limit reached." })).toBeTruthy();
  });

  it("says when the default waits for a binary path", async () => {
    hub.providers = [claude({ default: false }), second({ default: true, problem: "needsBinary" })];
    await show(<AccountWarning />);
    expect(screen.getByRole("button", { name: "Second needs a binary path." })).toBeTruthy();
  });
});

it("switches browser notifications and picks the events on the Notifications page", () => {
  render(<NotificationsSettings />);
  const events = screen.getByLabelText("Notify me");
  expect(events.textContent).toBe("When a session needs me");
  pickOption(events, "Also when a turn finishes");
  expect(events.textContent).toBe("Also when a turn finishes");
  const browser = screen.getByRole("switch", { name: "Browser notifications" });
  expect(browser.getAttribute("aria-checked")).toBe("false");
  if (typeof Notification === "undefined") {
    expect(browser.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/can't show notifications here/)).toBeTruthy();
  }
});
