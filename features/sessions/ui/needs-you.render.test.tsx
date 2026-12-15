// @vitest-environment happy-dom
// The Needs you deck, end to end and per item (D13): 50 sessions run through
// the real sessions host (the fake SDK), its events and the browser's stores
// into the real deck and the sidebar's count. Cards join and leave as
// sessions ask and are answered, here or elsewhere; the front card stays put
// while others come and go; the panes never move while the user answers.
// The front card is dragged and keyed (T-10): a permission granted by drag or
// key waits out its Undo, and nothing short of a deliberate drag answers.
//
// Beside chat/streaming.render.test.tsx, which does the same for the sidebar
// and the transcripts.

import { migrate, openDatabase, type HubEvent, type VerbContext } from "@dev-hub/core";
import { layoutStore, openView, setBadges } from "@dev-hub/core/client";
import { Button, TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "../chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "../fake-sdk.ts";
import { createSessionsFeature } from "../manifest.ts";
import { sessionCommands } from "./commands.ts";
import { NeedsYouDialog, QueueCount } from "./NeedsYou.tsx";
import { NotificationsWatcher } from "./Notifications.tsx";
import { leaveOtherBoxOutOfFormData } from "./chat/test-dom.ts";

const SESSIONS = 50;
const PROJECTS = [
  { id: "p1", name: "api", path: "/work/api", addedAt: "2026-01-01T00:00:00Z" },
  { id: "p2", name: "web", path: "/work/web", addedAt: "2026-01-01T00:00:00Z" },
];

// --- Render counting ---------------------------------------------------------

const renders = vi.hoisted(() => new Map<string, number>());
const counted = vi.hoisted(
  () =>
    <M extends object>(mod: M, keyOf: (name: string, props: never) => string | null): M => {
      const out = { ...mod } as Record<string, unknown>;
      for (const [name, value] of Object.entries(mod)) {
        if (typeof value !== "function" || !/^[A-Z]/.test(name)) continue;
        const Component = value as (props: never) => unknown;
        out[name] = (props: never) => {
          const key = keyOf(name, props);
          if (key) renders.set(key, (renders.get(key) ?? 0) + 1);
          return Component(props);
        };
      }
      return out as M;
    },
);

vi.mock(import("./DeckCard.tsx"), async (load) =>
  counted(await load(), (name, props: { card: { key: string } }) =>
    name === "DeckCard" ? `DeckCard:${props.card.key}` : null,
  ),
);

// --- The browser talks to the real sessions feature --------------------------

const hub = vi.hoisted(() => ({
  /** The panes focusPane was asked to focus. */
  focused: [] as string[],
  listeners: new Set<(event: HubEvent) => void>(),
  call: undefined as ((name: string, input: unknown) => Promise<unknown>) | undefined,
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: unknown = {}) =>
      JSON.parse(JSON.stringify(await hub.call!(name, input))),
    focusPane: (pane: "center" | "right") => {
      hub.focused.push(pane);
      real.focusPane(pane);
    },
    listenToHub: ({ onEvent }: { onEvent: (event: HubEvent) => void }) => {
      hub.listeners.add(onEvent);
      return () => void hub.listeners.delete(onEvent);
    },
  };
});

const fake = createFakeQuery();
const feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
const db = openDatabase(":memory:");
migrate(db, [feature]);
const ctx = {
  caller: "user",
  db,
  emit: (event: HubEvent) => {
    const wire = JSON.parse(JSON.stringify(event)) as HubEvent;
    for (const l of hub.listeners) l(wire);
  },
  call: async (name: string) => {
    if (name === "projects.list") return { projects: PROJECTS };
    throw new Error(`unexpected verb ${name}`);
  },
} as unknown as VerbContext;

hub.call = async (name, input) => {
  if (name === "projects.list") return { projects: PROJECTS };
  const verb = feature.verbs.find((v) => v.name === name);
  if (!verb) throw new Error(`no verb ${name}`);
  return verb.output.parse(await verb.run(verb.input.parse(input), ctx));
};

/** Lets the host read what the fake SDK delivered, then lets one frame pass. */
const frame = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
const frames = async (n = 3) => {
  for (let i = 0; i < n; i++) await frame();
};

// --- 50 sessions mid-turn -------------------------------------------------------

type Live = { session: SessionSummary; run: FakeRun };
const live: Live[] = [];
const id = (i: number) => live[i]!.session.id;

const question = (text: string, multiSelect = false) => ({
  questions: [
    {
      question: text,
      header: "Choice",
      multiSelect,
      options: [
        { label: "Yes", description: "Do it" },
        { label: "No", description: "Leave it" },
      ],
    },
  ],
});

/** What each session's last request was answered with, as Claude Code gets it. */
const asked = new Map<number, Promise<unknown>>();

/** Session `i` asks: a command on even numbers, a question on odd ones, or `input`'s questions. */
async function ask(i: number, input?: Record<string, unknown>) {
  const { run } = live[i]!;
  asked.set(
    i,
    input
      ? run.ask("AskUserQuestion", input)
      : i % 2 === 0
        ? run.ask("Bash", { command: `echo ${i}` })
        : run.ask("AskUserQuestion", question(`Go on with ${i}?`)),
  );
  await frame();
}

const dialog = () => screen.queryByRole("dialog", { name: "Needs you" });
/** The card in front: the only one not leaving. */
const front = () => document.querySelector<HTMLElement>("[data-deck-front]");
const frontTitle = () => front()?.querySelector("h3")?.textContent ?? null;
const count = () => document.querySelector("[data-deck-count]")?.textContent ?? null;
const said = () => document.querySelector("[data-deck-announce]")?.textContent ?? "";
const hint = () => document.querySelector("[data-deck-hint]")?.textContent ?? "";
const held = () => document.querySelector("[data-deck-held]")?.textContent ?? null;
const button = (name: string | RegExp) => within(dialog()!).getByRole("button", { name });
const sidebarCount = () => document.querySelector("[data-queue-count]")?.textContent ?? "0";
const views = () => layoutStore.getState().views;
/** What rendered since `since`: keys with a count that moved, and by how much. */
const changed = (since: Map<string, number>) =>
  Object.fromEntries(
    [...renders].flatMap(([k, n]) =>
      n !== (since.get(k) ?? 0) ? [[k, n - (since.get(k) ?? 0)]] : [],
    ),
  );
const click = (el: Element) => act(async () => void fireEvent.click(el));
const press = (key: string, init: Partial<KeyboardEventInit> = {}) =>
  act(async () => void fireEvent.keyDown(dialog()!, { key, ...init }));
const openRow = () => click(document.querySelector("[data-queue-count]")!.closest("button")!);
const close = async () => {
  await press("Escape");
  await frames();
};
/** Steps to the card of session `title`: back to the first card, then by Next. */
async function stepTo(title: string) {
  const previous = () => button("Previous card") as HTMLButtonElement;
  for (let n = 0; n < 20 && frontTitle() !== title && !previous().disabled; n++) {
    await click(previous());
  }
  for (let n = 0; n < 20 && frontTitle() !== title; n++) await click(button("Next card"));
  expect(frontTitle()).toBe(title);
}
async function pendingOf(sessionId: string) {
  const { requests } = (await hub.call!("sessions.pending", {})) as {
    requests: { sessionId: string; item: ChatItem }[];
  };
  return requests.filter((r) => r.sessionId === sessionId).map((r) => r.item);
}

// --- Dragging the front card ------------------------------------------------------

/** The clock the drag reads (performance.now), moved by `drag`. */
let clock = 10_000;
/**
 * Drags from `from` (inside the front card) by dx,dy over `ms` in 10 steps,
 * holds still for `hold` ms, and lets go. The card is 0px wide here, so the
 * line is at 120px.
 */
async function drag(from: Element, dx: number, dy: number, ms: number, hold = 120) {
  const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
  const at = (x: number, y: number) => ({
    clientX: 200 + x,
    clientY: 200 + y,
    pointerId: 7,
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    buttons: 1,
    bubbles: true,
  });
  try {
    await act(async () => void fireEvent.pointerDown(from, at(0, 0)));
    const start = clock;
    for (let i = 1; i <= 10; i++) {
      clock = start + (ms * i) / 10;
      await act(async () => void fireEvent.pointerMove(from, at((dx * i) / 10, (dy * i) / 10)));
    }
    clock += hold;
    await act(async () => void fireEvent.pointerMove(from, at(dx, dy)));
    await act(async () => void fireEvent.pointerUp(from, at(dx, dy)));
  } finally {
    now.mockRestore();
    clock += 1000;
  }
}
/** The front card's heading: its own surface, where a drag may start. */
const grip = () => front()!.querySelector("h3")!;

let subId = "";
const commandContext = {
  pane: "center",
  view: null,
  views: { center: null, right: null },
} as const;

beforeAll(async () => {
  document.title = "dev-hub";
  for (let i = 0; i < SESSIONS; i++) {
    const { session } = (await hub.call!("sessions.start", {
      projectId: PROJECTS[i % PROJECTS.length]!.id,
      prompt: `Task ${i}`,
    })) as { session: SessionSummary };
    const run = fake.runs.at(-1)!;
    run.push(sdk.init(`claude-${i}`));
    run.push(sdk.streamStart(`m${i}`));
    run.push(sdk.blockStart(0, "text"));
    run.push(sdk.delta(0, "Working"));
    live.push({ session, run });
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  render(
    <TooltipProvider>
      <NotificationsWatcher />
      <QueueCount />
      <NeedsYouDialog />
    </TooltipProvider>,
  );
  await frames(5);
});

afterAll(() => {
  cleanup();
  layoutStore.closeView("center");
  layoutStore.closeView("right");
});

describe("the Needs you deck with 50 sessions (D13)", () => {
  it("opens from g n with nothing waiting and says so", async () => {
    expect(sidebarCount()).toBe("0");
    const command = sessionCommands.find((c) => c.id === "sessions.queue")!;
    expect(command.shortcut).toBe("g n");
    await act(async () => command.run(commandContext));
    await frames();
    expect(dialog()?.textContent).toContain("Nothing waits for you");
    expect(count()).toBeNull();
    await close();
    expect(dialog()).toBeNull();
  });

  it("opens over the panes at the oldest request, naming its session and project", async () => {
    for (const i of [4, 1, 6, 3]) await ask(i);
    await frames();
    expect(sidebarCount()).toBe("4");
    expect(document.title).toBe("(4) dev-hub");
    const before = views();
    await openRow();
    await frames();
    expect(views()).toBe(before);
    expect(frontTitle()).toBe("Task 4");
    expect(count()).toBe("1 of 4");
    const card = within(front()!);
    expect(card.getByText("api")).toBeTruthy();
    expect(front()!.textContent).toContain("echo 4");
    expect(card.getByRole("button", { name: "Allow" })).toBeTruthy();
  });

  it("steps back and forth with the buttons and up and down arrows, stopping at the ends", async () => {
    await click(button("Next card"));
    expect([frontTitle(), count()]).toEqual(["Task 1", "2 of 4"]);
    // The card stepped past plays its exit where it was, out of reach.
    const leaving = document.querySelector("[data-deck-leaving]")!;
    expect(leaving.textContent).toContain("Task 4");
    expect(leaving.hasAttribute("inert")).toBe(true);
    expect(leaving.getAttribute("aria-hidden")).toBe("true");
    await press("ArrowUp");
    expect([frontTitle(), count()]).toEqual(["Task 6", "3 of 4"]);
    await press("ArrowUp");
    await press("ArrowUp");
    expect([frontTitle(), count()]).toEqual(["Task 3", "4 of 4"]);
    expect((button("Next card") as HTMLButtonElement).disabled).toBe(true);
    expect(hint()).toBe("This is the last card.");
    await press("ArrowDown");
    await click(button("Previous card"));
    await press("ArrowDown");
    await press("ArrowDown");
    expect([frontTitle(), count()]).toEqual(["Task 4", "1 of 4"]);
    expect((button("Previous card") as HTMLButtonElement).disabled).toBe(true);
  });

  it("adds a subagent's request at the back, under the subagent, and keeps the front", async () => {
    const { run } = live[10]!;
    run.push(sdk.blockStop(0));
    run.push(
      sdk.assistant("a10", [sdk.toolUse("toolu_A", "Agent", { description: "Find config" })]),
    );
    run.push(sdk.userText("Find the config file", "toolu_A"));
    run.push(
      sdk.assistant("s10", [sdk.text("Looking")], { parent: "toolu_A", agentId: "agent-1" }),
    );
    await frame();
    void run.ask("Bash", { command: "cat config" }, { agentID: "agent-1" });
    await frames();
    const { sessions } = (await hub.call!("sessions.list", {})) as { sessions: SessionSummary[] };
    subId = sessions.find((s) => s.parentId === id(10))!.id;
    expect([frontTitle(), count()]).toEqual(["Task 4", "1 of 5"]);
    expect(sidebarCount()).toBe("5");
    await stepTo(sessions.find((s) => s.id === subId)!.title);
    expect(front()!.textContent).toContain("in Task 10");
    expect(front()!.textContent).toContain("cat config");
    for (let n = 0; n < 4; n++) await click(button("Previous card"));
    expect(frontTitle()).toBe("Task 4");
  });

  it("leaves the front card alone while other sessions stream, end turns or ask", async () => {
    const before = new Map(renders);
    for (let f = 0; f < 5; f++) {
      for (const { run } of live) run.push(sdk.delta(0, ` tok${f}`));
      await frame();
    }
    const { run } = live[30]!;
    // The person opened Task 30 earlier (T-68), so its turn ending unseen makes it unread.
    await hub.call!("sessions.markRead", { id: id(30) });
    run.push(sdk.blockStop(0));
    run.push(sdk.assistant("m30", [sdk.text("Done")]));
    run.push(sdk.result("r30"));
    await ask(20);
    await frames();
    expect(changed(before)).toEqual({});
    expect([frontTitle(), count()]).toEqual(["Task 4", "1 of 6"]);
  });

  it("answering brings the next card forward and puts focus on it", async () => {
    await click(within(front()!).getByRole("button", { name: "Allow" }));
    await frames(4);
    expect(await pendingOf(id(4))).toEqual([]);
    expect([frontTitle(), count()]).toEqual(["Task 1", "1 of 5"]);
    expect(front()!.contains(document.activeElement)).toBe(true);
    expect(said()).not.toContain("elsewhere");
    // Five still wait, and Task 30's turn ended unseen: unread (T-56).
    expect(document.title).toBe("(6) dev-hub");
  });

  it("keeps the front card answered elsewhere in place, disabled, until the person moves on", async () => {
    const [request] = await pendingOf(id(1));
    await act(async () => {
      await hub.call!("sessions.answer", {
        id: id(1),
        requestId: (request as { requestId: string }).requestId,
        decision: "deny",
      });
    });
    await frames(4);
    expect([frontTitle(), count()]).toEqual(["Task 1", "1 of 5"]);
    expect(front()!.querySelector("[data-deck-gone]")?.textContent).toContain("Answered elsewhere");
    expect(said()).toContain("Answered elsewhere.");
    // Its form is out of use.
    const submit = within(front()!).getByRole("button", { name: "Submit" });
    expect(submit.closest("fieldset")?.disabled).toBe(true);
    // Moving on drops it.
    await press("ArrowUp");
    expect([frontTitle(), count()]).toEqual(["Task 6", "1 of 4"]);
  });

  it("keeps the front card of a session that stops, as withdrawn, until dismissed", async () => {
    await act(async () => {
      await hub.call!("sessions.stop", { id: id(6) });
    });
    await frames(4);
    expect([frontTitle(), count()]).toEqual(["Task 6", "1 of 4"]);
    expect(front()!.querySelector("[data-deck-gone]")?.textContent).toContain("Withdrawn");
    // Either side dismisses it; nothing is sent.
    await press("ArrowRight");
    await frames();
    expect([frontTitle(), count()]).toEqual(["Task 3", "1 of 3"]);
  });

  it("declining a question brings forward the card after it", async () => {
    await click(within(front()!).getByRole("button", { name: "Decline" }));
    await frames(4);
    expect(count()).toBe("1 of 2");
    // Answered here: no news.
    expect(said()).toBe("Card 1 of 2.");
    expect(front()!.textContent).toContain("cat config");
  });

  it("opening a card's session closes the deck and opens it in the right pane", async () => {
    const center = views().center;
    hub.focused.length = 0;
    await click(within(front()!).getByRole("button", { name: /^Open / }));
    await frames();
    expect(dialog()).toBeNull();
    expect(views().right).toEqual({ kind: "session", params: { id: subId } });
    expect(hub.focused).toEqual(["right"]);
    expect(views().center).toBe(center);
    // Opened again, the deck starts at that card while it still waits.
    await openRow();
    await frames();
    expect(front()!.textContent).toContain("cat config");
  });

  it("a badge that opens a view closes the deck, and its pane gets the focus", async () => {
    const right = views().right;
    const center = views().center;
    const Badge = ({ id }: { id: string }) => (
      <>
        <Button onClick={() => openView({ kind: "room", params: { id } }, "center")}>
          Its room
        </Button>
        <Button onClick={() => openView({ kind: "ticket", params: { id } }, "right")}>
          Its ticket
        </Button>
      </>
    );
    act(() => setBadges(new Map([["session", [Badge]]])));
    hub.focused.length = 0;
    await click(within(front()!).getByRole("button", { name: "Its room" }));
    await frames();
    expect(dialog()).toBeNull();
    expect(views()).toMatchObject({ center: { kind: "room", params: { id: subId } }, right });
    expect(hub.focused).toEqual(["center"]);
    await openRow();
    await frames();
    await click(within(front()!).getByRole("button", { name: "Its ticket" }));
    await frames();
    expect(dialog()).toBeNull();
    expect(hub.focused).toEqual(["center", "right"]);
    act(() => {
      setBadges(new Map());
      if (center) layoutStore.openView(center, "center");
      else layoutStore.closeView("center");
    });
    await openRow();
    await frames();
    expect(front()!.textContent).toContain("cat config");
  });

  it("sends a typed Other answer, single and multi-select alike", async () => {
    await ask(21, question("Which name?"));
    await ask(23, {
      questions: [
        question("Which fields?", true).questions[0],
        question("Which region?").questions[0],
      ],
    });
    await frames();
    await stepTo("Task 21");
    const single = within(front()!);
    await act(async () => {
      fireEvent.change(single.getByRole("textbox", { name: "Other answer to: Which name?" }), {
        target: { value: "Something else" },
      });
    });
    // Escape in the filled field leaves it for the card; the deck stays, the text too.
    const other = single.getByRole("textbox", { name: "Other answer to: Which name?" });
    other.focus();
    await act(async () => void fireEvent.keyDown(other, { key: "Escape" }));
    expect(dialog()).not.toBeNull();
    expect(document.activeElement).toBe(front());
    expect((other as HTMLInputElement).value).toBe("Something else");
    await click(single.getByRole("button", { name: "Submit" }));
    await frames(4);
    await expect(asked.get(21)).resolves.toMatchObject({
      updatedInput: { answers: { "Which name?": "Something else" } },
    });
    await stepTo("Task 23");
    const multi = within(front()!);
    await click(multi.getByRole("checkbox", { name: /Yes/ }));
    await act(async () => {
      fireEvent.change(multi.getByRole("textbox", { name: "Other answer to: Which fields?" }), {
        target: { value: "Phone" },
      });
    });
    await click(multi.getByRole("button", { name: "Next" }));
    await act(async () => {
      fireEvent.change(multi.getByRole("textbox", { name: "Other answer to: Which region?" }), {
        target: { value: "Later" },
      });
    });
    await click(multi.getByRole("button", { name: "Submit" }));
    await frames(4);
    await expect(asked.get(23)).resolves.toMatchObject({
      updatedInput: { answers: { "Which fields?": "Yes, Phone", "Which region?": "Later" } },
    });
  });

  // T-35: the Other box joins the form only once typed in, so here the browser leaves it out
  // of the form's data; the card reads its own controls, by Submit and by a swipe right alike.
  it("sends an Other answer the browser left out of the form's data, by Submit and by swipe", async () => {
    const restore = leaveOtherBoxOutOfFormData();
    try {
      await ask(25, question("Which name?"));
      await ask(27, {
        questions: [
          question("Which fields?", true).questions[0],
          question("Which region?").questions[0],
        ],
      });
      await frames();
      await openRow();
      await frames();
      await stepTo("Task 25");
      await act(async () => {
        fireEvent.change(
          within(front()!).getByRole("textbox", { name: "Other answer to: Which name?" }),
          { target: { value: "Something else" } },
        );
      });
      await click(within(front()!).getByRole("button", { name: "Submit" }));
      await frames(4);
      await expect(asked.get(25)).resolves.toMatchObject({
        updatedInput: { answers: { "Which name?": "Something else" } },
      });

      await stepTo("Task 27");
      const multi = within(front()!);
      await click(multi.getByRole("checkbox", { name: /Yes/ }));
      await act(async () => {
        fireEvent.change(multi.getByRole("textbox", { name: "Other answer to: Which fields?" }), {
          target: { value: "Phone" },
        });
      });
      await click(multi.getByRole("button", { name: "Next" }));
      await act(async () => {
        fireEvent.change(multi.getByRole("textbox", { name: "Other answer to: Which region?" }), {
          target: { value: "Later" },
        });
      });
      front()!.focus();
      await press("ArrowRight");
      await frames(4);
      await expect(asked.get(27)).resolves.toMatchObject({
        updatedInput: { answers: { "Which fields?": "Yes, Phone", "Which region?": "Later" } },
      });
    } finally {
      restore();
    }
  });

  // T-41: Other is a choice like the options; focusing its box chooses it, and a swipe
  // right with its box empty is refused like Submit.
  it("chooses Other on focus and refuses it empty, by swipe too", async () => {
    await ask(29, question("Which name?"));
    await frames();
    if (!dialog()) await openRow();
    await frames();
    await stepTo("Task 29");
    const card = within(front()!);
    await click(card.getByRole("radio", { name: /Yes/ }));
    const box = card.getByRole("textbox", { name: "Other answer to: Which name?" });
    await act(async () => void fireEvent.focus(box));
    expect((card.getByRole("radio", { name: /^Other/ }) as HTMLInputElement).checked).toBe(true);
    expect((card.getByRole("radio", { name: /Yes/ }) as HTMLInputElement).checked).toBe(false);
    front()!.focus();
    await press("ArrowRight");
    await frames(4);
    expect(frontTitle()).toBe("Task 29");
    expect(card.getByText("Choose an option or type your own answer.")).toBeTruthy();
    await act(async () => void fireEvent.change(box, { target: { value: "Maybe" } }));
    front()!.focus();
    await press("ArrowRight");
    await frames(4);
    await expect(asked.get(29)).resolves.toMatchObject({
      updatedInput: { answers: { "Which name?": "Maybe" } },
    });
  });

  // T-41 on multi-select: Other has a checkbox like the options; focusing its box ticks
  // it and leaves the other ticks, and Submit sends both.
  it("ticks Other on focus on multi-select, keeping the other ticks", async () => {
    await ask(31, question("Which fields?", true));
    await frames();
    if (!dialog()) await openRow();
    await frames();
    await stepTo("Task 31");
    const card = within(front()!);
    await click(card.getByRole("checkbox", { name: /Yes/ }));
    const other = card.getByRole("checkbox", { name: /^Other/ }) as HTMLInputElement;
    expect(other.checked).toBe(false);
    const box = card.getByRole("textbox", { name: "Other answer to: Which fields?" });
    await act(async () => (box as HTMLInputElement).focus());
    expect(other.checked).toBe(true);
    expect((card.getByRole("checkbox", { name: /Yes/ }) as HTMLInputElement).checked).toBe(true);
    await act(async () => void fireEvent.change(box, { target: { value: "Phone" } }));
    await click(card.getByRole("button", { name: "Submit" }));
    await frames(4);
    await expect(asked.get(31)).resolves.toMatchObject({
      updatedInput: { answers: { "Which fields?": "Yes, Phone" } },
    });
  });

  it("closes once the last card is answered", async () => {
    const left = await pendingOf(id(20));
    expect(left).toHaveLength(1);
    // The subagent's request goes elsewhere; Task 20's is the last, answered here.
    const [sub] = await pendingOf(subId);
    await act(async () => {
      await hub.call!("sessions.answer", {
        id: subId,
        requestId: (sub as { requestId: string }).requestId,
        decision: "allow",
      });
    });
    await frames(4);
    expect([frontTitle(), count()]).toEqual(["Task 20", "1 of 1"]);
    hub.focused.length = 0;
    await click(within(front()!).getByRole("button", { name: "Allow" }));
    await frames(4);
    expect(dialog()).toBeNull();
    expect(sidebarCount()).toBe("0");
    // The row that opened the deck went with the last card: focus goes to the center pane.
    expect(hub.focused).toEqual(["center"]);
  });

  it("ends with a card for a failed session to review: its status and Open, nothing to answer", async () => {
    live[40]!.run.fail(new Error("API Error: 529"));
    await frames();
    expect(sidebarCount()).toBe("1");
    await openRow();
    await frames();
    expect([frontTitle(), count()]).toEqual(["Task 40", "1 of 1"]);
    const card = within(front()!);
    expect(card.getByText("Error")).toBeTruthy();
    expect(card.queryByRole("button", { name: "Allow" })).toBeNull();
    await click(card.getByRole("button", { name: "Open Task 40" }));
    await frames();
    expect(dialog()).toBeNull();
    expect(views().right).toEqual({ kind: "session", params: { id: id(40) } });
  });
  it("a right drag on a permission grants nothing unless it is far, slow and held to the end", async () => {
    await ask(42);
    await ask(44);
    await frames();
    await openRow();
    await frames();
    expect([frontTitle(), count()]).toEqual(["Task 42", "1 of 2"]);
    // Short of the line: it springs back.
    await drag(grip(), 100, 0, 600);
    await frames();
    expect(frontTitle()).toBe("Task 42");
    expect(front()!.style.transform).toBe("");
    // Past the line but done in 150ms: too quick.
    await drag(grip(), 300, 0, 100, 50);
    await frames();
    expect(frontTitle()).toBe("Task 42");
    expect(hint()).toBe("Drag past the line and let go to answer.");
    // A fling: long enough, but let go while moving fast (2px/ms at the end).
    await drag(grip(), 1200, 0, 600, 0);
    await frames();
    expect(frontTitle()).toBe("Task 42");
    expect(await pendingOf(id(42))).toHaveLength(1);
  });

  it("a slow full drag holds the answer; Undo brings the card back with nothing sent", async () => {
    await drag(grip(), 200, 0, 600);
    await frames();
    expect([frontTitle(), count()]).toEqual(["Task 44", "1 of 1"]);
    expect(held()).toContain("Allowing: Run a command");
    expect(await pendingOf(id(42))).toHaveLength(1);
    await click(button("Undo"));
    await frames();
    expect([frontTitle(), count()]).toEqual(["Task 42", "1 of 2"]);
    expect(held()).toBeNull();
    expect(await pendingOf(id(42))).toHaveLength(1);
    // mod+z undoes too.
    await drag(grip(), -200, 0, 600);
    await frames();
    expect(held()).toContain("Denying: Run a command");
    await press("z", { ctrlKey: true, metaKey: true });
    await frames();
    expect(frontTitle()).toBe("Task 42");
    expect(await pendingOf(id(42))).toHaveLength(1);
  });

  it("sends a held answer after 5 seconds, and at once when the deck closes", async () => {
    // The deck's timers run on a fake clock from before the hold starts.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      await press("ArrowRight");
      expect(held()).toContain("Allowing");
      await act(async () => void vi.advanceTimersByTime(4900));
      expect(held()).toContain("Allowing");
      expect(await pendingOf(id(42))).toHaveLength(1);
      await act(async () => void vi.advanceTimersByTime(400));
    } finally {
      vi.useRealTimers();
    }
    await frames(4);
    await expect(asked.get(42)).resolves.toMatchObject({ behavior: "allow" });
    expect(held()).toBeNull();
    // The last card, held: the deck stays open for Undo until it closes.
    expect(frontTitle()).toBe("Task 44");
    await press("ArrowLeft");
    await frames();
    expect(dialog()).not.toBeNull();
    expect(held()).toContain("Denying");
    await close();
    expect(dialog()).toBeNull();
    await expect(asked.get(44)).resolves.toMatchObject({ behavior: "deny" });
  });

  it("typing or choosing in a question never drags it; right submits only a made choice, left skips", async () => {
    await ask(45);
    await ask(47);
    await frames();
    await openRow();
    await frames();
    expect(frontTitle()).toBe("Task 45");
    const card = within(front()!);
    const other = card.getByRole("textbox", { name: "Other answer to: Go on with 45?" });
    // A drag from the Other box or a choice is no drag.
    await drag(other, 300, 0, 600);
    await drag(card.getByRole("radio", { name: /Yes/ }), 300, 0, 600);
    await drag(card.getByText("Leave it"), 300, 0, 600);
    await frames();
    expect(frontTitle()).toBe("Task 45");
    expect(front()!.style.transform).toBe("");
    // ← and → typed in the field stay in the field: no answer, no skip. (↑ and ↓ there are the
    // questionnaire's own keys for its choices.)
    other.focus();
    await act(async () => void fireEvent.keyDown(other, { key: "ArrowRight" }));
    await act(async () => void fireEvent.keyDown(other, { key: "ArrowLeft" }));
    await frames();
    expect(frontTitle()).toBe("Task 45");
    // Right with no choice made: nothing is sent, the card says what's missing.
    await drag(grip(), 200, 0, 600);
    await frames();
    expect(frontTitle()).toBe("Task 45");
    expect(hint()).toBe("Choose an answer first.");
    expect(front()!.textContent).toContain("Choose an option or type your own answer.");
    expect(await pendingOf(id(45))).toHaveLength(1);
    // Left skips: the card goes behind, nothing is sent.
    await drag(grip(), -200, 0, 600);
    await frames();
    expect([frontTitle(), count()]).toEqual(["Task 47", "2 of 2"]);
    expect(await pendingOf(id(45))).toHaveLength(1);
    // Dragging down brings it back; a choice made, right submits it.
    await drag(grip(), 0, 120, 200);
    await frames();
    expect(frontTitle()).toBe("Task 45");
    await click(within(front()!).getByRole("radio", { name: /Yes/ }));
    front()!.focus();
    await press("ArrowRight");
    await frames(4);
    await expect(asked.get(45)).resolves.toMatchObject({
      updatedInput: { answers: { "Go on with 45?": "Yes" } },
    });
    expect([frontTitle(), count()]).toEqual(["Task 47", "1 of 1"]);
    // Dragging up at the last card goes nowhere.
    await drag(grip(), 0, -120, 200);
    await frames();
    expect(frontTitle()).toBe("Task 47");
    expect(hint()).toBe("This is the last card.");
    await close();
  });

  it("nothing but the main button of a primary pointer drags", async () => {
    await openRow();
    await frames();
    const from = grip();
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      for (const extra of [{ button: 2 }, { isPrimary: false }, { shiftKey: true }]) {
        const at = (x: number) => ({
          clientX: 200 + x,
          clientY: 200,
          pointerId: 9,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          buttons: 1,
          ...extra,
        });
        await act(async () => void fireEvent.pointerDown(from, at(0)));
        clock += 400;
        await act(async () => void fireEvent.pointerMove(from, at(300)));
        clock += 200;
        await act(async () => void fireEvent.pointerUp(from, at(300)));
      }
    } finally {
      now.mockRestore();
    }
    await frames();
    expect(frontTitle()).toBe("Task 47");
    expect(held()).toBeNull();
    expect(await pendingOf(id(47))).toHaveLength(1);
    await close();
  });
  it("a press the card never saw end, a second pointer or a new front card ends a drag unanswered", async () => {
    await ask(2);
    await ask(8);
    await frames();
    await openRow();
    await frames();
    expect([frontTitle(), count()]).toEqual(["Task 47", "1 of 3"]);
    await stepTo("Task 2");
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    const at = (x: number, extra: Record<string, unknown> = {}) => ({
      clientX: 200 + x,
      clientY: 200,
      pointerId: 7,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: 1,
      ...extra,
    });
    const fire = (type: "pointerDown" | "pointerMove" | "pointerUp", x: number, extra = {}) =>
      act(async () => void fireEvent[type](grip(), at(x, extra)));
    try {
      // Pressed, let go where the card didn't hear it; the mouse comes back with no button held,
      // and a later click 300px right is a click, not an Allow.
      await fire("pointerDown", 0);
      clock += 2000;
      await fire("pointerMove", 300, { buttons: 0 });
      await fire("pointerDown", 300);
      clock += 100;
      await fire("pointerUp", 300);
      // Pressed twice with no release between: the second press ends the first drag.
      await fire("pointerDown", 0);
      clock += 2000;
      await fire("pointerDown", 300);
      clock += 100;
      await fire("pointerUp", 300);
      // A second pointer mid-drag ends it.
      await fire("pointerDown", 0);
      clock += 200;
      await fire("pointerMove", 60);
      await fire("pointerDown", 60, { pointerId: 8, isPrimary: false });
      clock += 400;
      await fire("pointerMove", 300);
      clock += 200;
      await fire("pointerUp", 300);
      // Another card coming to the front mid-drag ends it.
      await fire("pointerDown", 0);
      clock += 200;
      await fire("pointerMove", 60);
      await press("ArrowUp");
      expect(frontTitle()).toBe("Task 8");
      clock += 400;
      await fire("pointerMove", 300);
      clock += 200;
      await fire("pointerUp", 300);
    } finally {
      now.mockRestore();
    }
    await frames();
    expect(held()).toBeNull();
    expect(frontTitle()).toBe("Task 8");
    expect(await pendingOf(id(2))).toHaveLength(1);
    expect(await pendingOf(id(8))).toHaveLength(1);
    expect(document.body.style.getPropertyValue("user-select")).toBe("");
  });

  it("a held key answers once; arrows typed in a field never step the deck", async () => {
    await press("ArrowRight", { repeat: true });
    await press("ArrowLeft", { repeat: true });
    await frames();
    expect(held()).toBeNull();
    expect(frontTitle()).toBe("Task 8");
    await stepTo("Task 47");
    const other = within(front()!).getByRole("textbox", { name: /^Other answer/ });
    other.focus();
    await act(async () => void fireEvent.keyDown(other, { key: "ArrowUp" }));
    await act(async () => void fireEvent.keyDown(other, { key: "ArrowDown" }));
    await frames();
    expect(frontTitle()).toBe("Task 47");
  });

  it("a second answer by drag sends the held one at once; a request gone meanwhile is never sent", async () => {
    await stepTo("Task 2");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      await press("ArrowRight");
      expect(held()).toContain("Allowing");
      expect(frontTitle()).toBe("Task 8");
      // Answering the next sends the first at once; only the latest can be undone.
      await press("ArrowLeft");
      expect(held()).toContain("Denying");
    } finally {
      vi.useRealTimers();
    }
    await frames(4);
    await expect(asked.get(2)).resolves.toMatchObject({ behavior: "allow" });
    expect(await pendingOf(id(8))).toHaveLength(1);
    // Task 8 is answered elsewhere while its Deny is held: nothing more is sent.
    const [request] = await pendingOf(id(8));
    await act(async () => {
      await hub.call!("sessions.answer", {
        id: id(8),
        requestId: (request as { requestId: string }).requestId,
        decision: "allow",
      });
    });
    await frames(4);
    await close();
    await frames(4);
    await expect(asked.get(8)).resolves.toMatchObject({ behavior: "allow" });
    expect(dialog()).toBeNull();
  });
});
