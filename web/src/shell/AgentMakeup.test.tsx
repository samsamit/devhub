// @vitest-environment happy-dom
// The `hub.agent` view: an agent's prompt parts in order, its tools with the
// description and parameters it reads, its built-in tools, model and effort;
// read again when its switches change; an error with a retry.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentMakeup } from "@dev-hub/core/client";
import { AgentMakeupView, typeText } from "./AgentMakeup.tsx";

const hub = vi.hoisted(() => ({
  onEvent: undefined as ((event: unknown) => void) | undefined,
  verbs: new Map<string, (input: unknown) => Promise<unknown>>(),
  calls: [] as { name: string; input: unknown }[],
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: (name: string, input: unknown) => {
      hub.calls.push({ name, input });
      return hub.verbs.get(name)?.(input) ?? Promise.reject(new Error(`no ${name}`));
    },
    listenToHub: ({ onEvent }: { onEvent: (event: unknown) => void }) => {
      hub.onEvent = onEvent;
      return () => {};
    },
  };
});

afterEach(() => {
  cleanup();
  hub.verbs.clear();
  hub.calls.length = 0;
});

const tool = (
  verb: string,
  risk: "read" | "write",
  extra: Partial<AgentMakeup["tools"][0]> = {},
) => ({
  name: `mcp__devhub__${verb.replace(".", "_")}`,
  verb,
  description: `Does ${verb}.`,
  parameters: { type: "object", properties: {} },
  risk,
  bound: [],
  ...extra,
});

const LEAD: AgentMakeup = {
  prompt: {
    mode: "append",
    parts: [
      { title: "Claude Code's system prompt", source: "Claude Code's own text", text: null },
      { title: "Brief", source: "dev-hub's lead feature", text: "# You are the lead\n\nDelegate." },
      { title: "Notes", source: "lead.notes", text: "- ship it" },
    ],
  },
  firstMessage: [],
  tools: [
    tool("sessions.list", "read"),
    tool("sessions.start", "write", {
      parameters: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "The project." },
          effort: { enum: ["low", "high"], description: "Reasoning effort." },
        },
        required: ["projectId"],
      },
    }),
    tool("rooms.post", "write", { bound: ["from"] }),
  ],
  builtIn: { only: ["AskUserQuestion"], except: [] },
  model: "opus",
  effort: null,
  notes: ["A chat that already runs may keep its prompt."],
};

function serve(makeup: AgentMakeup = LEAD) {
  hub.verbs.set("hub.agents", async () => ({
    agents: [{ key: "lead", title: "Lead", description: "Talks to you first.", defaults: "all" }],
  }));
  hub.verbs.set("hub.agentMakeup", async () => ({ makeup }));
}

const show = () => render(<AgentMakeupView params={{ agent: "lead" }} />);

it("shows the prompt's parts in order, and a part's text once opened", async () => {
  serve();
  show();
  const prompt = await screen.findByRole("region", { name: "System prompt" });
  expect(within(prompt).getByText(/Claude Code's own system prompt first, then/)).toBeTruthy();
  const parts = within(prompt).getAllByRole("listitem");
  expect(parts.map((li) => li.textContent)).toEqual([
    "1.Claude Code's system promptClaude Code's own text",
    expect.stringMatching(/^2\.Brief.*3 lines/),
    expect.stringMatching(/^3\.Notes.*1 line$/),
  ]);
  // Claude Code's own prompt has nothing to open; dev-hub's parts do.
  expect(within(parts[0]!).queryByRole("button")).toBeNull();
  expect(screen.queryByText(/Delegate\./)).toBeNull();
  // The button is named by what it shows: the part, where it comes from, its size.
  fireEvent.click(
    within(prompt).getByRole("button", { name: "2. Brief dev-hub's lead feature 3 lines" }),
  );
  expect(within(prompt).getByText(/Delegate\./)).toBeTruthy();
  // The lead is written no first message: no such section.
  expect(screen.queryByRole("region", { name: "First message" })).toBeNull();
});

it("shows what dev-hub writes into the first message apart from the system prompt", async () => {
  serve({
    ...LEAD,
    firstMessage: [
      { title: "The room", source: "Written for each room: its goal and members", text: null },
      { title: "Room contract", source: "The same in every room", text: "Post with rooms_post." },
    ],
  });
  show();
  const first = await screen.findByRole("region", { name: "First message" });
  expect(within(first).getByText(/arrives as a message, not in the system prompt/)).toBeTruthy();
  const parts = within(first).getAllByRole("listitem");
  // A part written anew each time says so and opens nothing; the fixed one shows its text.
  expect(parts[0]!.textContent).toBe("1.The roomWritten for each room: its goal and members");
  expect(within(parts[0]!).queryByRole("button")).toBeNull();
  fireEvent.click(within(parts[1]!).getByRole("button", { name: /Room contract/ }));
  expect(within(first).getByText("Post with rooms_post.")).toBeTruthy();
  // It is not listed under the system prompt.
  const prompt = screen.getByRole("region", { name: "System prompt" });
  expect(within(prompt).queryByText(/Room contract/)).toBeNull();
});

it("says when the prompt replaces Claude Code's", async () => {
  serve({
    ...LEAD,
    prompt: {
      mode: "replace",
      parts: [{ title: "Role file", source: "/lib/b.md", text: "Build." }],
    },
  });
  show();
  expect(await screen.findByText(/they replace Claude Code's own/)).toBeTruthy();
});

it("lists the tools by feature with risk, and a tool's description and parameters once opened", async () => {
  serve();
  show();
  const sessions = await screen.findByRole("group", { name: "Sessions tools" });
  expect(screen.getByText("dev-hub tools (3)")).toBeTruthy();
  expect(within(sessions).getByRole("button", { name: "sessions.list read" })).toBeTruthy();
  fireEvent.click(within(sessions).getByRole("button", { name: "sessions.start write" }));
  expect(within(sessions).getByText("Does sessions.start.")).toBeTruthy();
  expect(within(sessions).getByText("mcp__devhub__sessions_start")).toBeTruthy();
  const params = within(sessions).getByLabelText("Parameters of sessions.start");
  expect(params.textContent).toContain("projectIdstringrequired");
  expect(params.textContent).toContain('effort"low" | "high"optional');
  expect(params.textContent).toContain("Reasoning effort.");
  // A bound verb says which fields dev-hub fills in.
  const rooms = screen.getByRole("group", { name: "Rooms tools" });
  fireEvent.click(within(rooms).getByRole("button", { name: "rooms.post bound write" }));
  expect(within(rooms).getByText(/dev-hub fills in/).textContent).toContain("from");
});

it("shows the built-in tools, model, effort and notes", async () => {
  serve();
  show();
  const builtIn = await screen.findByRole("list", { name: "Built-in tools it keeps" });
  expect(builtIn.textContent).toBe("AskUserQuestion");
  expect(screen.getByText("opus")).toBeTruthy();
  expect(screen.getByText("The model's default")).toBeTruthy();
  expect(screen.getByText("A chat that already runs may keep its prompt.")).toBeTruthy();
});

it("says so when it keeps every built-in tool, or none", async () => {
  serve({ ...LEAD, builtIn: { only: null, except: ["WebFetch"] }, tools: [] });
  show();
  expect(await screen.findByText(/All of them/)).toBeTruthy();
  expect(screen.getByText("Taken away: WebFetch")).toBeTruthy();
  expect(screen.getByText(/None: every switch is off/)).toBeTruthy();
  cleanup();
  serve({ ...LEAD, builtIn: { only: [], except: [] } });
  show();
  expect(await screen.findByText(/None: it works through dev-hub's tools alone/)).toBeTruthy();
});

it("reads again when this agent's switches change, not another's", async () => {
  serve();
  show();
  await screen.findByRole("group", { name: "Sessions tools" });
  const reads = () => hub.calls.filter((c) => c.name === "hub.agentMakeup").length;
  expect(reads()).toBe(1);
  hub.verbs.set("hub.agentMakeup", async () => ({
    makeup: { ...LEAD, tools: [tool("sessions.list", "read")] },
  }));
  act(() => hub.onEvent?.({ type: "hub.agentToolsChanged", agent: { agent: "lib:builder" } }));
  expect(reads()).toBe(1);
  act(() => hub.onEvent?.({ type: "hub.agentToolsChanged", agent: { agent: "lead" } }));
  expect(await screen.findByText("dev-hub tools (1)")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Rooms tools" })).toBeNull();
});

it("reads again when a feature is switched, and on Refresh, keeping the page up meanwhile", async () => {
  serve();
  show();
  await screen.findByRole("group", { name: "Sessions tools" });
  const reads = () => hub.calls.filter((c) => c.name === "hub.agentMakeup").length;
  act(() => hub.onEvent?.({ type: "hub.features", features: [] }));
  expect(reads()).toBe(2);
  // A change no event tells of (its notes, say) shows on Refresh; no skeleton while it reads.
  let answer!: (value: unknown) => void;
  hub.verbs.set("hub.agentMakeup", () => new Promise((resolve) => (answer = resolve)));
  fireEvent.click(await screen.findByRole("button", { name: "Refresh" }));
  expect(reads()).toBe(3);
  expect(screen.getByRole("group", { name: "Sessions tools" })).toBeTruthy();
  expect((screen.getByRole("button", { name: /Refresh/ }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  answer({ makeup: { ...LEAD, model: "sonnet" } });
  expect(await screen.findByText("sonnet")).toBeTruthy();
  expect((screen.getByRole("button", { name: /Refresh/ }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

it("shows why it can't show the agent, with a retry", async () => {
  hub.verbs.set("hub.agents", async () => ({ agents: [] }));
  hub.verbs.set("hub.agentMakeup", () => Promise.reject(new Error('no agent "lead"')));
  show();
  expect((await screen.findByRole("alert")).textContent).toContain('No agent "lead"');
  serve();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("region", { name: "System prompt" })).toBeTruthy();
});

it("names a parameter's type in a few words", () => {
  expect(typeText({ type: "string" })).toBe("string");
  expect(typeText({ type: "array", items: { type: "string" } })).toBe("string[]");
  expect(typeText({ anyOf: [{ type: "string" }, { type: "null" }] })).toBe("string | null");
  expect(typeText({})).toBe("any");
});
