// @vitest-environment happy-dom
// Settings' Agents page: one agent at a time, a Read and a Write switch per
// feature, a mark where a switch differs from the default, and a reset.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { openSelect, pickOption } from "@dev-hub/core/ui/testing";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { agentToolsStore, emptyState, layoutStore, type AgentTools } from "@dev-hub/core/client";
import { AgentsSettings } from "./Agents.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  agentToolsStore.reset(emptyState);
});

const AGENTS = [
  {
    key: "lead",
    title: "Lead",
    description: "Talks to you first.",
    group: "Built in",
    defaults: "all",
    writes: [] as string[],
    hasMakeup: true,
  },
  {
    key: "lib:builder",
    title: "lib:builder",
    description: "Builds.",
    group: "Personal library: acme",
    defaults: "read",
    writes: [] as string[],
    hasMakeup: true,
  },
  {
    key: "project-sessions",
    title: "Project sessions",
    description: "Every session dev-hub starts in a project.",
    group: "Built in",
    defaults: "read",
    writes: ["sessions"],
    hasMakeup: false,
  },
];

/** A fake hub: each agent's choices over its defaults, as the server keeps them. */
function serve(agents = AGENTS) {
  const choices = new Map<string, boolean>();
  const item = (key: string): AgentTools => {
    const found = agents.find((a) => a.key === key)!;
    const defaults = found.defaults as "all" | "read";
    const one = (feature: string, risk: string) => {
      const own = choices.get(`${key}/${feature}/${risk}`);
      const def = defaults === "all" || risk === "read" || found.writes.includes(feature);
      return own ?? def;
    };
    return {
      agent: key,
      defaults,
      writes: found.writes,
      features: [
        { feature: "sessions", read: one("sessions", "read"), write: one("sessions", "write") },
        { feature: "projects", read: one("projects", "read"), write: null },
        { feature: "hub", read: one("hub", "read"), write: one("hub", "write") },
      ],
    };
  };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const input = JSON.parse((init?.body as string) ?? "{}") as Record<string, string> & {
      on?: boolean | null;
    };
    if (url.endsWith("hub.agents")) return Response.json({ ok: true, output: { agents } });
    if (url.endsWith("hub.setAgentTool")) {
      const key = `${input.agent}/${input.feature}/${input.risk}`;
      const found = agents.find((a) => a.key === input.agent)!;
      const def =
        found.defaults === "all" ||
        input.risk === "read" ||
        found.writes.includes(input.feature as string);
      if (input.on === null || input.on === def) choices.delete(key);
      else choices.set(key, input.on as boolean);
    }
    return Response.json({ ok: true, output: { agent: item(input.agent as string) } });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const bodies = (fetch: ReturnType<typeof serve>, verb: string) =>
  fetch.mock.calls
    .filter(([url]) => url.endsWith(verb))
    .map(([, init]) => JSON.parse(init?.body as string) as unknown);

it("shows the first agent's switches per feature, None where a feature has no such verbs", async () => {
  serve();
  render(<AgentsSettings />);
  expect(await screen.findByRole("switch", { name: "Sessions write" })).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Sessions read" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  expect(screen.getByRole("switch", { name: "Sessions write" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  expect(screen.queryByRole("switch", { name: "Projects write" })).toBeNull();
  expect(screen.getByText("None")).toBeTruthy();
  // Core's own verbs are a group under a plain name.
  expect(screen.getByRole("switch", { name: "dev-hub write" })).toBeTruthy();
  expect(screen.getByText(/Off applies at once; on, from the agent's next turn/)).toBeTruthy();
  expect(screen.getByText("Talks to you first.")).toBeTruthy();
  expect(screen.queryByText("changed")).toBeNull();
});

it("groups the agents by where they come from and says which agents it leaves out, and why", async () => {
  serve();
  render(<AgentsSettings />);
  const list = openSelect(await screen.findByLabelText("Agent"));
  const groups = within(list)
    .getAllByRole("group")
    .map((g) =>
      within(g)
        .getAllByRole("option")
        .map((o) => o.textContent),
    );
  expect(groups).toEqual([["Lead", "Project sessions"], ["lib:builder"]]);
  expect(within(list).getByText("Personal library: acme")).toBeTruthy();
  fireEvent.keyDown(list, { key: "Escape" });
  // Picked, it shows where it comes from: two projects may have agents of one name.
  pickOption(screen.getByLabelText("Agent"), "lib:builder");
  expect(screen.getByRole("combobox", { name: "Agent" }).textContent).toContain(
    "Personal library: acme",
  );
  expect(screen.getByText(/\.claude\/agents/).textContent).toMatch(
    /tools of the session that runs them/,
  );
});

it("switches one off at once, marks it changed, and resets every change to the defaults", async () => {
  const fetch = serve();
  render(<AgentsSettings />);
  fireEvent.click(await screen.findByRole("switch", { name: "Sessions write" }));
  await waitFor(() =>
    expect(
      screen.getByRole("switch", { name: "Sessions write" }).getAttribute("aria-checked"),
    ).toBe("false"),
  );
  const row = screen.getByText("Sessions").closest('[role="row"]') as HTMLElement;
  expect(within(row).getByText("changed")).toBeTruthy();
  expect(bodies(fetch, "hub.setAgentTool")).toEqual([
    { agent: "lead", feature: "sessions", risk: "write", on: false },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
  await waitFor(() => expect(screen.queryByText("changed")).toBeNull());
  expect(bodies(fetch, "hub.setAgentTool").at(-1)).toEqual({
    agent: "lead",
    feature: "sessions",
    risk: "write",
    on: null,
  });
  expect(
    (screen.getByRole("button", { name: "Reset to defaults" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

it("picks another agent with the select: a role starts with write off", async () => {
  serve();
  render(<AgentsSettings />);
  await screen.findByRole("switch", { name: "Sessions write" });
  pickOption(screen.getByLabelText("Agent"), "lib:builder");
  await waitFor(() => expect(screen.getByText("Builds.")).toBeTruthy());
  await waitFor(() =>
    expect(
      screen.getByRole("switch", { name: "Sessions write" }).getAttribute("aria-checked"),
    ).toBe("false"),
  );
  expect(screen.getByText(/read on, write off/)).toBeTruthy();
});

it("shows project sessions' default writes, marks only differences, and when it applies", async () => {
  const fetch = serve();
  render(<AgentsSettings />);
  await screen.findByRole("switch", { name: "Sessions write" });
  pickOption(screen.getByLabelText("Agent"), "Project sessions");
  await waitFor(() => expect(screen.getByText(/starts in a project/)).toBeTruthy());
  const write = () => screen.getByRole("switch", { name: "Sessions write" });
  await waitFor(() => expect(write().getAttribute("aria-checked")).toBe("true"));
  expect(screen.getByRole("switch", { name: "dev-hub write" }).getAttribute("aria-checked")).toBe(
    "false",
  );
  expect(screen.queryByText("changed")).toBeNull();
  expect(screen.getByText(/Default: read on; write off but for Sessions/)).toBeTruthy();
  expect(screen.getByText(/a stopped session gets them when it resumes/)).toBeTruthy();
  // No make-up page of its own: each session's own lists its tools.
  expect(screen.queryByRole("button", { name: "See its prompt and tools" })).toBeNull();
  fireEvent.click(write());
  await waitFor(() => expect(screen.getByText("changed")).toBeTruthy());
  expect(bodies(fetch, "hub.setAgentTool").at(-1)).toEqual({
    agent: "project-sessions",
    feature: "sessions",
    risk: "write",
    on: false,
  });
});

it("opens the chosen agent's make-up page on the right, and tells Settings", async () => {
  serve();
  const onShow = vi.fn();
  render(<AgentsSettings onShow={onShow} />);
  await screen.findByRole("switch", { name: "Sessions write" });
  pickOption(screen.getByLabelText("Agent"), "lib:builder");
  await waitFor(() => expect(screen.getByText("Builds.")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "See its prompt and tools" }));
  expect(layoutStore.getState().views.right).toEqual({
    kind: "hub.agent",
    params: { agent: "lib:builder" },
  });
  expect(onShow).toHaveBeenCalledOnce();
  layoutStore.closeView("right");
});

it("says what to do when no running feature creates agents", async () => {
  serve([]);
  render(<AgentsSettings />);
  expect(await screen.findByText("No agents to switch")).toBeTruthy();
});
