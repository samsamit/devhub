// @vitest-environment happy-dom
// Auto-switch in the browser on faked verbs (docs/specs/auto-switch.md 6):
// the block in Settings → Providers switches it, sets the threshold and the
// order through sessions.setAutoSwitch, and says which sessions can move;
// the sidebar foot's card says where new sessions start while the default is
// nearly full.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { AutoSwitchSettings } from "../auto-switch.ts";
import type { ProviderSummary } from "../providers.ts";
import type { SessionSummary } from "../chat.ts";
import { fromItems } from "@dev-hub/core/client";

const hub = vi.hoisted(() => ({
  providers: [] as unknown[],
  account: undefined as unknown,
  auto: { on: false, threshold: 90, order: [] } as AutoSwitchSettings,
  calls: [] as [string, unknown][],
  fail: undefined as string | undefined,
  failRefresh: undefined as string | undefined,
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: Record<string, unknown>) => {
      hub.calls.push([name, input]);
      if (name === "sessions.providers") {
        if (input.refresh && hub.failRefresh) throw new Error(hub.failRefresh);
        return { providers: hub.providers, autoSwitch: hub.auto };
      }
      if (name === "sessions.account") return hub.account;
      if (name === "sessions.setAutoSwitch") {
        if (hub.fail) throw new Error(hub.fail);
        hub.auto = { ...hub.auto, ...input };
        return { autoSwitch: hub.auto };
      }
      return {};
    },
    listenToHub: () => () => {},
  };
});

const { ProvidersSettings } = await import("./ProvidersPage.tsx");
const { ProviderFoot } = await import("./ProviderFoot.tsx");
const { AccountWarning } = await import("./Account.tsx");
const { providersStore } = await import("./providers-data.ts");
const { loadAccount } = await import("./account-data.ts");
const { sessionsStore } = await import("./data.ts");

const LATER = new Date(Date.now() + 3 * 3600_000).toISOString();
const reading = (utilization: number) => ({
  utilization,
  resetsAt: LATER,
  status: "allowed" as const,
  readAt: new Date().toISOString(),
  reset: false,
});

const provider = (patch: Partial<ProviderSummary>): ProviderSummary => ({
  id: "own",
  name: "Claude",
  color: "neutral",
  binary: null,
  directory: null,
  folder: "~/.claude",
  args: {},
  env: {},
  default: false,
  account: null,
  signedIn: true,
  path: "/usr/local/bin/claude",
  version: "2.1.332",
  versionNote: null,
  models: null,
  checkedAt: new Date().toISOString(),
  problem: null,
  error: null,
  limits: { fiveHour: reading(40), sevenDay: null, scoped: [] },
  limitsAt: new Date().toISOString(),
  sessions: 0,
  createdAt: "2026-11-27T09:00:00Z",
  ...patch,
});
const claude = (patch: Partial<ProviderSummary> = {}) => provider({ default: true, ...patch });
const tokenB = provider({ id: "t", name: "Token B", binary: "/u/bin/claude-b" });
const work = provider({
  id: "w",
  name: "Work",
  directory: "/u/.claude-work",
  folder: "~/.claude-work",
});

async function show(node: React.ReactNode) {
  const view = render(node);
  if (hub.account) await act(async () => loadAccount(true));
  await waitFor(() => expect(providersStore.getState().ids.length).toBe(hub.providers.length));
  return view;
}
const block = () => screen.getByRole("region", { name: "Auto-switch" });
const setCalls = () => hub.calls.filter(([name]) => name === "sessions.setAutoSwitch");

beforeEach(() => {
  hub.providers = [claude(), tokenB, work];
  hub.auto = { on: false, threshold: 90, order: [] };
  hub.account = undefined;
  hub.calls = [];
  hub.fail = undefined;
  hub.failRefresh = undefined;
});
afterEach(cleanup);

describe("the auto-switch block in Settings → Providers", () => {
  it("is off at first, showing only the switch; switching it on saves at once", async () => {
    await show(<ProvidersSettings />);
    expect(within(block()).queryByRole("list")).toBeNull();
    await act(async () => fireEvent.click(within(block()).getByRole("switch")));
    expect(setCalls()).toEqual([["sessions.setAutoSwitch", { on: true }]]);
    // On, with an empty order: it says what is missing.
    expect(await within(block()).findByRole("status")).toHaveProperty(
      "textContent",
      "Add a provider to the order to use auto-switch.",
    );
  });

  it("lists the default first and fixed, then the order, then the providers never used", async () => {
    hub.auto = { on: true, threshold: 90, order: ["w", "t"] };
    await show(<ProvidersSettings />);
    const order = within(block()).getByRole("list", { name: "Providers auto-switch may use" });
    const rows = within(order)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(rows).toEqual(["1ClaudeDefault, tried first", "2Work", "3Token B"]);
    await act(async () =>
      fireEvent.click(within(order).getByRole("button", { name: "Move Token B up" })),
    );
    expect(setCalls().at(-1)).toEqual(["sessions.setAutoSwitch", { order: ["t", "w"] }]);
    await act(async () =>
      fireEvent.click(within(order).getByRole("checkbox", { name: "Use Work automatically" })),
    );
    expect(setCalls().at(-1)).toEqual(["sessions.setAutoSwitch", { order: ["t"] }]);
    expect(within(order).getByText("Never used")).toBeTruthy();
  });

  it("moves within the order as shown when the default is ranked from before", async () => {
    // Token B was ranked, then made the default: the list shows Work alone after it.
    hub.providers = [provider({ id: "own", name: "Claude" }), { ...tokenB, default: true }, work];
    hub.auto = { on: true, threshold: 90, order: ["own", "t", "w"] };
    await show(<ProvidersSettings />);
    const order = within(block()).getByRole("list", { name: "Providers auto-switch may use" });
    expect(
      within(order)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["1Token BDefault, tried first", "2Claude", "3Work"]);
    await act(async () =>
      fireEvent.click(within(order).getByRole("button", { name: "Move Claude down" })),
    );
    expect(setCalls().at(-1)).toEqual(["sessions.setAutoSwitch", { order: ["w", "own"] }]);
  });

  it("saves the threshold as a whole percent from 50 to 99 on the slider", async () => {
    hub.auto = { on: true, threshold: 90, order: ["t"] };
    await show(<ProvidersSettings />);
    const slider = within(block()).getByRole("slider", { name: "Switch at" });
    expect(slider.getAttribute("aria-valuemin")).toBe("50");
    expect(slider.getAttribute("aria-valuemax")).toBe("99");
    expect(slider.getAttribute("aria-valuenow")).toBe("90");
    expect(within(block()).getByText("90%")).toBeTruthy();
    await act(async () => fireEvent.keyDown(slider, { key: "ArrowLeft" }));
    expect(setCalls()).toEqual([["sessions.setAutoSwitch", { threshold: 89 }]]);
    expect(within(block()).getByText("89%")).toBeTruthy();
    await act(async () => fireEvent.keyDown(slider, { key: "End" }));
    await act(async () => fireEvent.keyDown(slider, { key: "Home" }));
    expect(setCalls().slice(1)).toEqual([
      ["sessions.setAutoSwitch", { threshold: 99 }],
      ["sessions.setAutoSwitch", { threshold: 50 }],
    ]);
  });

  it("says which providers sessions can move between, folder by folder", async () => {
    hub.auto = { on: true, threshold: 90, order: ["t"] };
    await show(<ProvidersSettings />);
    const lines = within(block()).getByRole("list", { name: "Which sessions can move" });
    expect(
      within(lines)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      "Sessions on Claude's own folder can move between Claude and Token B.",
      "Work is alone on ~/.claude-work: its sessions stay on it, and only new sessions go there.",
    ]);
  });

  it("shows why a change was refused", async () => {
    hub.fail = "the order names a provider dev-hub doesn't have";
    await show(<ProvidersSettings />);
    await act(async () => fireEvent.click(within(block()).getByRole("switch")));
    expect(within(block()).getByRole("alert").textContent).toBe(
      "the order names a provider dev-hub doesn't have",
    );
  });
});

describe("the sidebar's foot and warning: calm while auto-switch covers (T-15)", () => {
  const reached = {
    fiveHour: { ...reading(100), status: "rejected" as const },
    sevenDay: null,
    scoped: [],
  };

  it("shows the provider new sessions go to, marked switched, and no warning at the top", async () => {
    hub.providers = [claude({ limits: reached }), tokenB];
    hub.auto = { on: true, threshold: 90, order: ["t"] };
    hub.account = { account: null, signedIn: true, error: null, limits: reached };
    // Two sessions at work on Claude, one idle, and a subagent (counted with its parent).
    const s = (id: string, status: string, parentId: string | null = null) =>
      ({
        id,
        status,
        parentId,
        kind: parentId ? "subagent" : "session",
        accountId: "own",
        claudeSessionId: "c",
        homeDirectory: null,
      }) as unknown as SessionSummary;
    sessionsStore.reset(
      fromItems(
        [s("a", "running"), s("b", "waiting"), s("c", "idle"), s("d", "running", "a")],
        (x) => x.id,
      ),
    );
    const { container } = await show(
      <>
        <AccountWarning />
        <ProviderFoot />
      </>,
    );
    const trigger = await screen.findByRole("button", {
      name: /^Claude, 5-hour 100% used, limit reached; Token B, 5-hour 40% used, new sessions start here\. Auto-switched, Claude back at .+\. Change the default$/,
    });
    // Calm: Claude's own row says it is full; where new sessions go is fine.
    expect(within(trigger).getByText("new").className).toContain("text-status-info");
    expect(within(trigger).getByText(/^auto-switched/).className).not.toMatch(/status-danger/);
    expect(container.textContent).not.toMatch(/Usage limit reached/);
    act(() => trigger.focus());
    expect(
      await screen.findByText(
        /Auto-switch sends new sessions to Token B: Claude's 5-hour limit is reached/,
      ),
    ).toBeTruthy();
    const own = screen.getByRole("region", { name: "Claude" });
    expect(own.textContent).toMatch(/Limit reached.*2 sessions running/);
    expect(screen.getByRole("region", { name: "Token B" }).textContent).toMatch(
      /New sessions go here/,
    );
  });

  it("is amber when the provider work moved to is past the threshold too", async () => {
    hub.providers = [
      claude({ limits: reached }),
      { ...tokenB, limits: { fiveHour: reading(94), sevenDay: null, scoped: [] } },
    ];
    hub.auto = { on: true, threshold: 90, order: ["t"] };
    await show(<ProviderFoot />);
    const trigger = await screen.findByRole("button", {
      name: /Token B, 5-hour 94% used, near limit, new sessions start here\. Auto-switched, 5-hour at 94%/,
    });
    expect(within(trigger).getByText("new").className).toContain("text-status-warning");
  });

  it("is red, with the warning at the top, when every provider is at its limit", async () => {
    hub.providers = [claude({ limits: reached }), { ...tokenB, limits: reached }];
    hub.auto = { on: true, threshold: 90, order: ["t"] };
    hub.account = { account: null, signedIn: true, error: null, limits: reached };
    await show(
      <>
        <AccountWarning />
        <ProviderFoot />
      </>,
    );
    const trigger = await screen.findByRole("button", {
      name: /^New sessions: Claude, 5-hour 100% used, every provider at its limit/,
    });
    expect(trigger.querySelector(".text-status-danger")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Every provider is at its usage limit/ }),
    ).toBeTruthy();
  });

  it("is red when auto-switch is off and the default is full", async () => {
    hub.providers = [claude({ limits: reached }), tokenB];
    hub.account = { account: null, signedIn: true, error: null, limits: reached };
    await show(
      <>
        <AccountWarning />
        <ProviderFoot />
      </>,
    );
    expect(
      await screen.findByRole("button", {
        name: /^New sessions: Claude, 5-hour 100% used, 5-hour limit reached/,
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Claude: Usage limit reached/ })).toBeTruthy();
  });

  it("names the default quietly while it has room", async () => {
    hub.providers = [
      claude({ limits: { fiveHour: reading(42), sevenDay: null, scoped: [] } }),
      tokenB,
    ];
    hub.auto = { on: true, threshold: 90, order: ["t"] };
    await show(<ProviderFoot />);
    const trigger = await screen.findByRole("button", { name: /^Default provider: Claude/ });
    act(() => trigger.focus());
    expect(await screen.findByText("Usage limits. New sessions start on Claude.")).toBeTruthy();
  });
});

describe("the sidebar's foot lists every provider in use (T-61)", () => {
  const reached = {
    fiveHour: { ...reading(100), status: "rejected" as const },
    sevenDay: null,
    scoped: [],
  };
  const on = (id: string, accountId: string) =>
    ({
      id,
      status: "running",
      parentId: null,
      kind: "session",
      accountId,
      claudeSessionId: "c",
      homeDirectory: null,
    }) as unknown as SessionSummary;
  const rowsIn = (trigger: HTMLElement) =>
    [...trigger.querySelectorAll("[data-foot-row]")].map((r) => r.textContent);
  const open = (trigger: HTMLElement) =>
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });

  beforeEach(() => sessionsStore.reset(fromItems([], (x: SessionSummary) => x.id)));

  it("default only: the one quiet line, its bar and percent", async () => {
    sessionsStore.reset(fromItems([on("a", "own")], (x) => x.id));
    await show(<ProviderFoot />);
    const trigger = await screen.findByRole("button", { name: /^Default provider: Claude/ });
    expect(rowsIn(trigger)).toEqual([]);
    expect(within(trigger).getAllByRole("progressbar")).toHaveLength(1);
  });

  it("switched: the default's bar and the switched-to provider's, the latter marked new", async () => {
    hub.providers = [claude({ limits: reached }), tokenB, work];
    hub.auto = { on: true, threshold: 90, order: ["t"] };
    await show(<ProviderFoot />);
    const trigger = await screen.findByRole("button", { name: /Token B, 5-hour 40% used, new/ });
    expect(rowsIn(trigger)).toEqual(["Claude100%", "Token Bnew40%"]);
    const bars = within(trigger).getAllByRole("progressbar");
    expect(bars.map((b) => b.getAttribute("aria-valuetext"))).toEqual([
      "100% used, limit reached",
      "40% used",
    ]);
    expect(bars[0]!.className).toContain("bg-status-danger");
    expect(trigger.textContent).toMatch(/auto-switched, Claude back at/);
  });

  it("two in use: a provider a session runs on shows beside the default", async () => {
    sessionsStore.reset(fromItems([on("a", "own"), on("b", "t")], (x) => x.id));
    await show(<ProviderFoot />);
    const trigger = await screen.findByRole("button", {
      name: "Claude, 5-hour 40% used, new sessions start here; Token B, 5-hour 40% used. Change the default",
    });
    expect(rowsIn(trigger)).toEqual(["Claudenew40%", "Token B40%"]);
    // The card names them: no native tooltip of a name over it (T-120).
    expect(trigger.querySelector("[title]:not([title=''])")).toBeNull();
  });

  it("a provider whose week is reached keeps its 5-hour bar, with a red mark (T-104)", async () => {
    const week = { ...reading(100), status: "rejected" as const };
    hub.providers = [
      claude(),
      { ...tokenB, limits: { fiveHour: reading(3), sevenDay: week, scoped: [] } },
    ];
    sessionsStore.reset(fromItems([on("b", "t")], (x) => x.id));
    await show(<ProviderFoot />);
    const trigger = await screen.findByRole("button", { name: /Token B, 5-hour 3% used, weekly/ });
    expect(rowsIn(trigger)).toEqual(["Claudenew40%", "Token B3%"]);
    expect(within(trigger).getByText("weekly limit reached")).toBeTruthy();
    const [own, other] = trigger.querySelectorAll("[data-foot-row]");
    expect(own!.querySelector(".text-status-danger")).toBeNull();
    expect(other!.querySelector(".text-status-danger")).toBeTruthy();
  });

  it("unknown usage: says not read yet, and the menu checks it without a model request", async () => {
    hub.providers = [
      claude(),
      { ...tokenB, limits: { fiveHour: null, sevenDay: null, scoped: [] } },
    ];
    sessionsStore.reset(fromItems([on("b", "t")], (x) => x.id));
    await show(<ProviderFoot />);
    const trigger = await screen.findByRole("button", { name: /Token B, usage not read yet/ });
    expect(rowsIn(trigger)).toEqual(["Claudenew40%", "Token Bnot read yet"]);
    open(trigger);
    const check = await screen.findByRole("menuitem", { name: "Check Token B's usage" });
    await act(async () => fireEvent.click(check));
    await waitFor(() =>
      expect(hub.calls).toContainEqual(["sessions.providers", { refresh: true, id: "t" }]),
    );
    // Read and still nothing: it says so rather than "not read yet" again.
    await waitFor(() => expect(rowsIn(trigger)).toEqual(["Claudenew40%", "Token Bnone reported"]));
  });

  it("a check that fails says why", async () => {
    hub.providers = [
      claude(),
      { ...tokenB, limits: { fiveHour: null, sevenDay: null, scoped: [] } },
    ];
    sessionsStore.reset(fromItems([on("b", "t")], (x) => x.id));
    await show(<ProviderFoot />);
    const trigger = await screen.findByRole("button", { name: /Token B, usage not read yet/ });
    hub.failRefresh = "Token B is gone";
    open(trigger);
    await act(async () =>
      fireEvent.click(await screen.findByRole("menuitem", { name: "Check Token B's usage" })),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't check Token B's usage: Token B is gone",
    );
    expect(rowsIn(trigger)).toEqual(["Claudenew40%", "Token Bnot read yet"]);
  });
});
