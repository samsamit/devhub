// @vitest-environment happy-dom
// The Triggers page, its switch-on dialog, the Project settings part and the
// Needs you card on faked verbs and hub events.

import { closeSettings, getSettings, type HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Notice, Trigger } from "../contract.ts";

const hub = vi.hoisted(() => ({
  triggers: [] as unknown[],
  notices: [] as unknown[],
  projects: [
    { id: "p1", name: "storefront", path: "/w/storefront", hidden: false },
    { id: "p2", name: "billing", path: "/w/billing", hidden: false },
  ],
  calls: [] as [string, any][],
  fail: new Map<string, string>(),
  approved: null as Record<string, unknown> | null,
  changes: [] as string[],
  commands: [] as unknown[],
  testMeanings: "m1",
  listeners: new Set<(e: unknown) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push([name, input]);
      const failure = hub.fail.get(name);
      if (failure) throw new Error(failure);
      if (name === "triggers.list") return { triggers: hub.triggers, notices: hub.notices };
      if (name === "projects.list") return { projects: hub.projects };
      if (name === "triggers.runs") return { runs: [] };
      if (name === "triggers.catalogue") {
        return {
          kinds: [
            {
              kind: "ticket",
              subjects: [
                { name: "category", label: "Category", type: "enum", values: ["open", "done"] },
              ],
              placeholders: [
                { name: "ticket.key", description: "The key" },
                { name: "ticket.title", description: "The title", agentWritable: true },
              ],
            },
            {
              kind: "workspace",
              subjects: [
                { name: "ready", label: "Ready to remove", type: "enum", values: ["yes", "no"] },
              ],
              placeholders: [{ name: "workspace.report", description: "What was removed" }],
            },
          ],
          actions: [
            {
              type: "notify",
              label: "Tell me",
              class: "safe",
              description: "A card in Needs you.",
            },
            {
              type: "stopSessions",
              label: "Stop sessions",
              class: "changes",
              description: "Stops them.",
            },
            {
              type: "startSession",
              label: "Start a session",
              class: "changes",
              description: "Starts one.",
            },
            {
              type: "moveTicket",
              label: "Move the ticket",
              class: "changes",
              description: "Moves it.",
            },
            {
              type: "removeWorkspace",
              label: "Remove the workspace",
              class: "yours",
              description: "Removes the worktree.",
            },
            {
              type: "script",
              label: "Run my script",
              class: "yours",
              description: "Runs your command.",
            },
          ],
          states: ["todo", "review", "done"],
          presets: [
            {
              id: "done-stop-sessions",
              name: "When a ticket is done, stop its sessions",
              description: "",
              draft: {
                kind: "ticket",
                conditions: [{ on: "category", is: "done" }],
                heldForMin: 30,
                actions: [{ type: "stopSessions", includeWaiting: false }],
              },
            },
          ],
        };
      }
      if (name === "triggers.get") {
        const trigger = hub.triggers.find((t: any) => t.id === input.triggerId);
        return {
          trigger,
          meaningsHash: "m1",
          approvedDefinition: hub.approved,
          definition: trigger,
          changes: hub.changes,
          commands: hub.commands,
        };
      }
      if (name === "triggers.setCommand") {
        hub.commands = [
          { actionId: input.actionId, command: input.command, args: input.args, state: "pinned" },
        ];
        return {
          trigger: hub.triggers[0],
          commands: hub.commands,
          warnings: ["Imports aren't pinned."],
        };
      }
      if (name === "triggers.test") {
        return {
          matching: 7,
          meaningsHash: hub.testMeanings,
          items: [
            {
              itemId: "t1",
              projectId: "p1",
              label: "ST-1 Fix checkout",
              matchedSince: "2026-12-14T08:00:00Z",
              matchedForMin: 95,
              dueAt: "2026-12-14T08:30:00Z",
              due: true,
              wouldDo: ["Stop 2 sessions"],
            },
          ],
        };
      }
      if (name === "triggers.setOn") return { trigger: hub.triggers[0], matching: 7 };
      if (name === "triggers.dismiss") return { dismissed: 1 };
      return {};
    },
    listenToHub: (l: { onEvent: (e: unknown) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { TriggersSettings } = await import("./TriggersSettings.tsx");
const { ProjectTriggers } = await import("./ProjectTriggers.tsx");
const { TriggerDialogs, triggerActions } = await import("./parts.tsx");
const { default: ui } = await import("./index.tsx");
const { triggersKind, TriggerCard } = await import("./needs-you.tsx");
const { loadState, triggersStore, noticesStore } = await import("./data.ts");

const trigger = (id: string, extra: Partial<Trigger> = {}): Trigger => ({
  id,
  projectId: "p1",
  name: `Trigger ${id}`,
  kind: "ticket",
  conditions: [{ on: "category", is: "done" }],
  heldForMin: 30,
  actions: [{ id: "a1", type: "stopSessions", includeWaiting: false }],
  state: "off",
  pausedReason: null,
  definitionHash: "h1",
  approved: false,
  approvedAt: null,
  maxPerHour: 20,
  allowYoursAll: false,
  updatedBy: "person",
  createdAt: "2026-12-14T09:00:00.000Z",
  updatedAt: "2026-12-14T09:00:00.000Z",
  lastRun: null,
  ...extra,
});
const notice = (id: string, triggerId: string, extra: Partial<Notice> = {}): Notice => ({
  id,
  triggerId,
  triggerName: `Trigger ${triggerId}`,
  projectId: "p1",
  runId: "r",
  text: `told ${id}`,
  at: new Date(Date.now() - 60_000).toISOString(),
  dismissed: false,
  ...extra,
});
const emit = (event: HubEvent) =>
  act(() => {
    for (const listener of hub.listeners) listener(event);
    triggersStore.flush();
    noticesStore.flush();
  });

beforeEach(() => {
  hub.triggers = [];
  hub.notices = [];
  hub.calls = [];
  hub.fail.clear();
  hub.approved = null;
  hub.changes = [];
  hub.commands = [];
  hub.testMeanings = "m1";
  loadState.set({ state: "loading" });
});
afterEach(() => {
  // The confirmations are module state: close one a test left open.
  const dialog = screen.queryByRole("alertdialog");
  if (dialog) fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  cleanup();
  act(() => closeSettings({ discard: true }));
});

describe("the feature's registration", () => {
  it("adds a Settings page, a project part and a trigger kind of Needs you", () => {
    expect(ui.settings?.map((p) => [p.id, p.title, p.group])).toEqual([
      ["triggers", "Triggers", "Work"],
    ]);
    expect(ui.projectSettings?.map((p) => p.title)).toEqual(["Triggers"]);
    expect(ui.needsYou?.map((k) => k.kind)).toEqual(["trigger"]);
  });
});

describe("the list", () => {
  it("shows scope, a sentence, the last run and the switch, or the pause", async () => {
    hub.triggers = [
      trigger("a", {
        state: "on",
        lastRun: {
          id: "r1",
          triggerId: "a",
          projectId: "p1",
          at: new Date(Date.now() - 5 * 60_000).toISOString(),
          itemKind: "ticket",
          itemId: "t1",
          itemLabel: "ST-1",
          depth: 0,
          outcome: "done",
          actions: [],
          note: "",
        },
      }),
      trigger("b", { projectId: null, state: "paused", pausedReason: "it looped" }),
    ];
    render(<TriggersSettings />);
    await screen.findByText("Trigger a");
    expect(screen.getAllByText(/When a ticket has been done for 30 min/)).toHaveLength(2);
    expect(screen.getByText("storefront")).toBeTruthy();
    expect(screen.getByText("Last run: done 5 min ago")).toBeTruthy();
    expect(screen.getByText("All projects")).toBeTruthy();
    expect(screen.getByText("Paused: It looped.")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Trigger a: on" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.getByRole("switch", { name: "Trigger b: on" }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("is empty with a way to a new trigger, and follows events per trigger", async () => {
    render(<TriggersSettings />);
    await screen.findByText("No triggers yet");
    emit({ type: "triggers.upserted", trigger: trigger("a") });
    await screen.findByText("Trigger a");
    emit({ type: "triggers.upserted", trigger: trigger("a", { name: "Renamed" }) });
    await screen.findByText("Renamed");
    emit({ type: "triggers.removed", id: "a", projectId: "p1" });
    await screen.findByText("No triggers yet");
  });

  it("shows a failed load with its message and a retry", async () => {
    hub.fail.set("triggers.list", "boom");
    render(<TriggersSettings />);
    await screen.findByText(/boom/i);
    hub.fail.clear();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("No triggers yet");
  });

  it("switching off goes straight to the verb", async () => {
    hub.triggers = [trigger("a", { state: "on" })];
    render(<TriggersSettings />);
    fireEvent.click(await screen.findByRole("switch", { name: "Trigger a: on" }));
    await waitFor(() =>
      expect(hub.calls.find(([n]) => n === "triggers.setOn")?.[1]).toEqual({
        projectId: "p1",
        triggerId: "a",
        on: false,
      }),
    );
  });
});

describe("switching on", () => {
  const open = async () => {
    render(
      <>
        <TriggersSettings />
        <TriggerDialogs />
      </>,
    );
    fireEvent.click(await screen.findByRole("switch", { name: "Trigger a: on" }));
    return screen.findByRole("alertdialog");
  };

  it("shows what is approved and how many match, and sends the hashes from get", async () => {
    hub.triggers = [trigger("a", { definitionHash: "h-now" })];
    hub.changes = ["name", "kind", "projectId", "conditions", "heldForMin", "actions"];
    const dialog = await open();
    await within(dialog).findByText(/7 items match now/);
    expect(within(dialog).getByText("You haven't approved this one yet")).toBeTruthy();
    expect(within(dialog).getByText("Ticket is done")).toBeTruthy();
    expect(hub.calls.some(([n]) => n === "triggers.setOn")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve and switch on" }));
    await waitFor(() =>
      expect(hub.calls.find(([n]) => n === "triggers.setOn")?.[1]).toEqual({
        projectId: "p1",
        triggerId: "a",
        on: true,
        hash: "h-now",
        meaningsHash: "m1",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("shows the diff against the last approved definition", async () => {
    hub.triggers = [trigger("a", { heldForMin: 120, updatedBy: "agent" })];
    hub.changes = ["heldForMin"];
    hub.approved = {
      name: "Trigger a",
      kind: "ticket",
      projectId: "p1",
      allowYoursAll: false,
      conditions: [{ on: "category", is: "done" }],
      heldForMin: 30,
      actions: [{ type: "stopSessions", includeWaiting: false }],
    };
    const dialog = await open();
    await within(dialog).findByText("Changed since you last approved it");
    expect(within(dialog).getByText("30 min")).toBeTruthy();
    expect(within(dialog).getByText("2 hours")).toBeTruthy();
  });

  it("shows a stale-hash refusal and offers the current version", async () => {
    hub.triggers = [trigger("a")];
    const dialog = await open();
    await within(dialog).findByText(/7 items match now/);
    hub.fail.set("triggers.setOn", "the trigger changed since it was shown");
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve and switch on" }));
    await within(dialog).findByText(/the trigger changed since it was shown/i);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    // A refused approval cannot be sent again until the dialog shows the current version.
    expect(within(dialog).getByRole("button", { name: "Approve and switch on" })).toHaveProperty(
      "disabled",
      true,
    );
    hub.fail.clear();
    const gets = () => hub.calls.filter(([n]) => n === "triggers.get").length;
    const before = gets();
    fireEvent.click(within(dialog).getByRole("button", { name: "Show it as it is now" }));
    await waitFor(() => expect(gets()).toBe(before + 1));
  });
});

describe("switching on, more", () => {
  it("refuses to approve a version the store has moved past, and when the reads disagree", async () => {
    hub.triggers = [trigger("a")];
    render(
      <>
        <TriggersSettings />
        <TriggerDialogs />
      </>,
    );
    fireEvent.click(await screen.findByRole("switch", { name: "Trigger a: on" }));
    const dialog = await screen.findByRole("alertdialog");
    await within(dialog).findByText(/7 items match now/);
    const approve = within(dialog).getByRole("button", { name: "Approve and switch on" });
    expect(approve).toHaveProperty("disabled", false);
    emit({ type: "triggers.upserted", trigger: trigger("a", { definitionHash: "h2" }) });
    await within(dialog).findByText("This changed since it opened.");
    expect(approve).toHaveProperty("disabled", true);
  });

  it("says so when get and test read different meanings", async () => {
    hub.triggers = [trigger("a")];
    hub.testMeanings = "other";
    render(
      <>
        <TriggersSettings />
        <TriggerDialogs />
      </>,
    );
    fireEvent.click(await screen.findByRole("switch", { name: "Trigger a: on" }));
    const dialog = await screen.findByRole("alertdialog");
    await within(dialog).findByText(/changed while it was being read/i);
  });
});

describe("the row menu", () => {
  it("leaves Switch on out while the form has unsaved edits", () => {
    const labels = (dirty: boolean) =>
      triggerActions(trigger("a"), { open: false, run: () => {}, dirty }).flatMap((a) =>
        a.type === "item" ? [a.label] : [],
      );
    expect(labels(false)).toEqual(["Switch on…", "Delete…"]);
    expect(labels(true)).toEqual(["Delete…"]);
    expect(
      triggerActions(trigger("a", { state: "on" }), {
        open: false,
        run: () => {},
        dirty: true,
      }).flatMap((a) => (a.type === "item" ? [a.label] : [])),
    ).toEqual(["Switch off", "Delete…"]);
  });
});

describe("one trigger", () => {
  it("tests it and lists the matching items", async () => {
    hub.triggers = [trigger("a")];
    render(<TriggersSettings item="a" />);
    await screen.findByText("Trigger a", { selector: "h4" });
    const [button] = screen.getAllByRole("button", { name: "Test" });
    fireEvent.click(button!);
    await screen.findByText("7 items match now.");
    expect(screen.getByText("ST-1 Fix checkout")).toBeTruthy();
    expect(screen.getByText("Stop 2 sessions")).toBeTruthy();
    expect(screen.getByText("Showing the first 1.")).toBeTruthy();
    expect(hub.calls.find(([n]) => n === "triggers.test")?.[1]).toEqual({
      projectId: "p1",
      triggerId: "a",
    });
  });

  it("says a trigger that is gone is gone", async () => {
    render(<TriggersSettings item="zz" />);
    await screen.findByText("This trigger is gone");
  });

  it("opens a new trigger from a preset, off, with the preset's parts filled in", async () => {
    render(<TriggersSettings item="new?preset=done-stop-sessions" />);
    expect(
      await screen.findByDisplayValue("When a ticket is done, stop its sessions"),
    ).toBeTruthy();
    expect(screen.getByDisplayValue("30")).toBeTruthy();
    expect(getSettings().open).toBe(false);
  });
});

describe("the form's job and move actions", () => {
  const withActions = (actions: unknown[]) => {
    hub.triggers = [trigger("a", { actions: actions as Trigger["actions"] })];
    loadState.set({ state: "ready" });
  };

  it("warns, without blocking, about agent-written text in a looser-mode job, and calls it yours", async () => {
    withActions([
      {
        id: "a1",
        type: "startSession",
        prompt: "Fix {ticket.title}",
        permissionMode: "auto",
        bindTicket: true,
      },
    ]);
    render(<TriggersSettings item="a" />);
    expect(await screen.findByText(/which an agent can write/)).toBeTruthy();
    expect(screen.getByText("Yours only")).toBeTruthy();
    expect(screen.getByDisplayValue("Fix {ticket.title}")).toBeTruthy();
  });

  it("shows a room as yours, without a mode or a model to pick (T-97)", async () => {
    const job = {
      id: "a1",
      type: "startSession",
      prompt: "Go",
      permissionMode: "default",
      bindTicket: true,
    };
    withActions([{ ...job, as: "room" }]);
    render(<TriggersSettings item="a" />);
    const select = await screen.findByRole("combobox", { name: "Start the ticket in" });
    expect(select.textContent).toBe("A room");
    expect(screen.getByText("Yours only")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Permission mode" })).toBeNull();
    expect(screen.queryByLabelText("Model")).toBeNull();
  });

  it("has no such warning in default mode, and the Move action warns about loops", async () => {
    withActions([
      {
        id: "a1",
        type: "startSession",
        prompt: "Fix {ticket.title}",
        permissionMode: "default",
        bindTicket: false,
      },
      { id: "a2", type: "moveTicket", state: "review" },
    ]);
    render(<TriggersSettings item="a" />);
    expect(await screen.findByText(/can start a loop/)).toBeTruthy();
    expect(screen.queryByText(/which an agent can write/)).toBeNull();
    expect(screen.queryByText("Yours only")).toBeNull();
  });
});

describe("the workspace kind", () => {
  it("shows removeWorkspace with its badge and both options as switches", async () => {
    hub.triggers = [
      trigger("w", {
        kind: "workspace",
        conditions: [{ on: "ready", is: "yes" }],
        actions: [
          { id: "a1", type: "removeWorkspace", requireMerged: true, worktreeOnly: false },
        ] as never,
      }),
    ];
    render(<TriggersSettings item="w" />);
    expect(await screen.findByText("Yours only")).toBeTruthy();
    const merged = screen.getByRole("switch", { name: /Only if its branch is merged/ });
    const worktrees = screen.getByRole("switch", { name: /Worktrees only/ });
    expect(merged.getAttribute("aria-checked")).toBe("true");
    expect(worktrees.getAttribute("aria-checked")).toBe("false");
    expect(
      screen.getByText(/remove the workspace \(only if merged, custom ones too\)/),
    ).toBeTruthy();
    // No condition on the session: the editor says a skipped removal isn't retried.
    expect(screen.getByText(/isn't tried again until the workspace stops matching/)).toBeTruthy();
  });
});

describe("the script action", () => {
  const scripted = () =>
    trigger("s", { actions: [{ id: "a1", type: "script", timeoutSec: 90 }] as never });

  it("shows the badge, the timeout and that no command is set", async () => {
    hub.triggers = [scripted()];
    render(<TriggersSettings item="s" />);
    expect(await screen.findByText("Yours only")).toBeTruthy();
    const timeout = screen.getByLabelText(/timeout/i) as HTMLInputElement;
    expect(timeout.value).toBe("90");
    expect(await screen.findByText(/No command set/)).toBeTruthy();
    expect(screen.getByText(/imports/i)).toBeTruthy();
    expect(screen.getByText(/run my script/)).toBeTruthy();
  });

  it("sets the command from the person's own click and shows it pinned", async () => {
    hub.triggers = [scripted()];
    render(<TriggersSettings item="s" />);
    fireEvent.change(await screen.findByLabelText("Command"), {
      target: { value: "/opt/tools/run.sh" },
    });
    fireEvent.change(screen.getByLabelText("Arguments, one per line"), {
      target: { value: "--fast\n/opt/tools/lib.sh" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Pin this command" }));
    await waitFor(() =>
      expect(hub.calls.find(([n]) => n === "triggers.setCommand")?.[1]).toEqual({
        projectId: "p1",
        triggerId: "s",
        actionId: "a1",
        command: "/opt/tools/run.sh",
        args: ["--fast", "/opt/tools/lib.sh"],
      }),
    );
    expect(await screen.findByText(/Pinned/)).toBeTruthy();
  });

  it("offers the all-projects opt-in only for all projects with a yours-only action, and sends it", async () => {
    hub.triggers = [trigger("s", { projectId: null, actions: scripted().actions })];
    render(<TriggersSettings item="s" />);
    const box = await screen.findByRole("switch", { name: "Allow my actions in every project" });
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(hub.calls.find(([n]) => n === "triggers.update")?.[1]).toMatchObject({
        allowYoursAll: true,
      }),
    );
  });

  it("has no opt-in in a project's trigger", async () => {
    hub.triggers = [scripted()];
    render(<TriggersSettings item="s" />);
    await screen.findByText("Yours only");
    expect(screen.queryByRole("switch", { name: /every project/ })).toBeNull();
  });

  it("warns beside Confirm which file changed", async () => {
    hub.triggers = [scripted()];
    hub.commands = [
      {
        actionId: "a1",
        command: "/opt/tools/run.sh",
        args: [],
        state: "changed",
        reason: "/opt/tools/run.sh changed since you pinned it: read it before confirming",
      },
    ];
    render(<TriggersSettings item="s" />);
    expect(await screen.findByText(/run\.sh changed since you pinned it/)).toBeTruthy();
    expect(screen.getByText(/Don't put secrets in arguments/)).toBeTruthy();
  });

  it("says why a command was refused, and offers to confirm a changed one", async () => {
    hub.triggers = [scripted()];
    hub.commands = [
      {
        actionId: "a1",
        command: "/opt/tools/run.sh",
        args: [],
        state: "changed",
        reason: "its executable or a script file differs from what was pinned",
      },
    ];
    hub.fail.set("triggers.setCommand", "/w/storefront/x.sh is inside the project folder");
    render(<TriggersSettings item="s" />);
    expect(await screen.findByText(/Changed/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm this command" }));
    expect(await screen.findByText(/inside the project folder/)).toBeTruthy();
    expect(hub.calls.find(([n]) => n === "triggers.setCommand")?.[1]).toMatchObject({
      command: "/opt/tools/run.sh",
      args: [],
    });
  });
});

describe("the project part", () => {
  it("lists only that project's triggers", async () => {
    hub.triggers = [
      trigger("a"),
      trigger("b", { projectId: "p2" }),
      trigger("c", { projectId: null }),
    ];
    render(<ProjectTriggers project="p2" />);
    await screen.findByText("Trigger b");
    expect(screen.queryByText("Trigger a")).toBeNull();
    expect(screen.queryByText("Trigger c")).toBeNull();
  });
});

describe("the Needs you card", () => {
  it("is one entry per trigger, kept the same while nothing changed", async () => {
    hub.notices = [notice("n1", "a"), notice("n2", "a"), notice("n3", "b")];
    hub.triggers = [trigger("a"), trigger("b")];
    const off = triggersKind.subscribe(() => {});
    await waitFor(() => expect(triggersKind.read()).toHaveLength(2));
    const first = triggersKind.read();
    expect(first.map((e) => e.id).toSorted((x, y) => x.localeCompare(y))).toEqual(["a", "b"]);
    expect(triggersKind.read()).toBe(first);
    emit({ type: "triggers.notice", notice: { ...notice("n3", "b"), dismissed: true } });
    expect(triggersKind.read().map((e) => e.id)).toEqual(["a"]);
    off();
  });

  it("folds a trigger's notices into one card and dismisses them together", async () => {
    hub.notices = [notice("n1", "a"), notice("n2", "a"), notice("n3", "a"), notice("n4", "a")];
    hub.triggers = [trigger("a", { projectId: null })];
    const failed: string[] = [];
    render(
      <TriggerCard
        id="a"
        gone={null}
        onAnswering={() => {}}
        onFailed={(m) => failed.push(m)}
        onOpen={() => {}}
      />,
    );
    await screen.findByText(/Trigger: Trigger a/);
    expect(screen.getAllByText(/^told n/)).toHaveLength(3);
    expect(screen.getByText("and 1 more")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open trigger" }));
    expect(getSettings()).toMatchObject({ open: true, page: "triggers", item: "a" });
    hub.fail.set("triggers.dismiss", "nope");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(failed).toEqual(["Nope."]));
    hub.fail.clear();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(hub.calls.filter(([n]) => n === "triggers.dismiss").at(-1)?.[1]).toEqual({
        projectId: null,
        triggerId: "a",
      }),
    );
  });
});
