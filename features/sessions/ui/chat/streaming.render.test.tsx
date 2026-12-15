// @vitest-environment happy-dom
// D13 render isolation, end to end: 50 sessions stream at once through the
// real sessions host (driven by the fake SDK), its events, the browser's
// event handler and stores, into the real sidebar and session views. A delta
// for session X re-renders only X's transcript; a status change only X's row;
// a tool-call summary only X's transcript; a subagent's progress only its own
// row and its line in its parent's transcript.
//
// Components are wrapped to count their renders by what they show (a session
// row by session id, a transcript item by item id). The manual check of frame
// times is `pnpm stress` (app/stress.ts).

import { migrate, openDatabase, type HubEvent, type VerbContext } from "@dev-hub/core";
import {
  createTreeStore,
  layoutStore,
  parseTreeKey,
  useLayout,
  useTreeChildren,
  type PaneId,
  type TreeSource,
  type ViewRef,
} from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useSyncExternalStore } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "../../chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "../../fake-sdk.ts";
import { createSessionsFeature } from "../../manifest.ts";
import sessionsUi from "../index.tsx";
import { SessionView } from "../SessionView.tsx";
import { fixtureTranscript } from "./fixtures.ts";
import { stubLayout } from "./test-dom.ts";

const SESSIONS = 50;
const FRAMES = 20;
const PROJECTS = [
  { id: "p1", name: "api", path: "/work/api", addedAt: "2026-01-01T00:00:00Z" },
  { id: "p2", name: "web", path: "/work/web", addedAt: "2026-01-01T00:00:00Z" },
  { id: "p3", name: "infra", path: "/work/infra", addedAt: "2026-01-01T00:00:00Z" },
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
const byItem = vi.hoisted(
  () => (_: string, props: { item?: { id: string } }) =>
    props.item ? `item:${props.item.id}` : null,
);

vi.mock(import("./messages.tsx"), async (load) => counted(await load(), byItem));
vi.mock(import("./ToolCall.tsx"), async (load) => counted(await load(), byItem));
vi.mock(import("./ToolSummary.tsx"), async (load) => counted(await load(), byItem));
vi.mock(import("../progress.tsx"), async (load) =>
  counted(await load(), (name, props: { id: string }) =>
    name === "SubagentProgressLine" ? `Progress:${props.id}` : null,
  ),
);
vi.mock(import("./PermissionCard.tsx"), async (load) => counted(await load(), byItem));
vi.mock(import("./QuestionCard.tsx"), async (load) => counted(await load(), byItem));
vi.mock(import("../SessionNode.tsx"), async (load) =>
  counted(await load(), (name, props: { id: string }) => `${name}:${props.id}`),
);
vi.mock(import("../SessionView.tsx"), async (load) =>
  counted(await load(), (name, props: { params?: { id?: string } }) =>
    name === "SessionView" ? `SessionView:${props.params?.id}` : null,
  ),
);

// --- The browser talks to the real sessions feature --------------------------

const hub = vi.hoisted(() => ({
  listeners: new Set<(event: HubEvent) => void>(),
  call: undefined as ((name: string, input: unknown) => Promise<unknown>) | undefined,
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    // Through JSON, as over HTTP and the WebSocket.
    callVerb: async (name: string, input: unknown = {}) =>
      JSON.parse(JSON.stringify(await hub.call!(name, input))),
    listenToHub: ({ onEvent }: { onEvent: (event: HubEvent) => void }) => {
      hub.listeners.add(onEvent);
      return () => void hub.listeners.delete(onEvent);
    },
  };
});

const fake = createFakeQuery(undefined, {
  email: "dev@example.com",
} as Parameters<typeof createFakeQuery>[1]);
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
  // Claude Code's own folders and probes stay out of the test.
  if (name === "sessions.external") return { sessions: [] };
  if (name === "sessions.commands")
    return { commands: [], models: [], defaults: { model: null, effort: null } };
  const verb = feature.verbs.find((v) => v.name === name);
  if (!verb) throw new Error(`no verb ${name}`);
  return verb.output.parse(await verb.run(verb.input.parse(input), ctx));
};

/** Lets the host read what the fake SDK delivered, then lets one frame pass. */
const frame = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

// --- The shell, as web/src/App.tsx wires it -----------------------------------

const sessionView = sessionsUi.views!.find((v) => v.kind === "session")!;

function PaneTitle({ view }: { view: ViewRef }) {
  renders.set("PaneTitle", (renders.get("PaneTitle") ?? 0) + 1);
  return <h2>{sessionView.useTitle!(view.params)}</h2>;
}

function Pane({ pane, view }: { pane: PaneId; view: ViewRef | null }) {
  if (!view) return null;
  return (
    <section>
      <PaneTitle view={view} />
      <SessionView params={view.params} pane={pane} />
    </section>
  );
}

// --- The sidebar's tree, as the shell draws it (the shell is outside features) -------

const projectsSource: TreeSource = {
  id: "test.projects",
  subscribe: () => () => {},
  getSnapshot: (() => {
    const snapshot = {
      nodes: PROJECTS.map((p) => ({ kind: "project", id: p.id, parent: null, label: p.name })),
    };
    return () => snapshot;
  })(),
};
const part = sessionsUi.sidebarTree!;
const tree = createTreeStore([projectsSource, ...part.sources!]);
const rows = new Map(part.rows!.map((r) => [r.kind, r.Row]));

function TreeChildren({ parent }: { parent: string }) {
  const keys = useTreeChildren(tree, parent);
  renders.set("TreeChildren", (renders.get("TreeChildren") ?? 0) + 1);
  return (
    <ul>
      {keys.map((key) => (
        <TreeItem key={key} node={key} />
      ))}
    </ul>
  );
}

function TreeItem({ node }: { node: string }) {
  const ref = parseTreeKey(node)!;
  const count = useTreeChildren(tree, node).length;
  const Row = rows.get(ref.kind);
  if (!Row) return null;
  return (
    <li data-tree-node={node}>
      <Row id={ref.id} count={count}>
        {count > 0 ? <TreeChildren parent={node} /> : null}
      </Row>
    </li>
  );
}

function Sidebar() {
  useEffect(() => tree.start(), []);
  const roots = useSyncExternalStore(tree.subscribe, () => tree.getState().roots);
  const Wrap = part.Wrap!;
  return (
    <Wrap>
      {roots.map((key) => (
        <TreeChildren key={key} parent={key} />
      ))}
    </Wrap>
  );
}

function Shell() {
  const views = useLayout();
  renders.set("Shell", (renders.get("Shell") ?? 0) + 1);
  return (
    <TooltipProvider>
      <aside>
        <Sidebar />
      </aside>
      <Pane pane="center" view={views.center} />
      <Pane pane="right" view={views.right} />
    </TooltipProvider>
  );
}

// --- 50 sessions mid-turn -------------------------------------------------------

/** Delivers SDK messages to a session's query, in order. */
const feed = (run: FakeRun, ...messages: Parameters<FakeRun["push"]>[0][]) =>
  messages.forEach((m) => run.push(m));

type Live = { session: SessionSummary; run: FakeRun; streamingItem: string };
const live: Live[] = [];
const prose = fixtureTranscript.flatMap((i) => ("text" in i && i.text ? [i.text] : []));

let restoreLayout: () => void;
beforeAll(async () => {
  restoreLayout = stubLayout();
  for (let i = 0; i < SESSIONS; i++) {
    const projectId = PROJECTS[i % PROJECTS.length]!.id;
    const { session } = (await hub.call!("sessions.start", {
      projectId,
      prompt: `Task ${i}: ${prose[i % prose.length]}`,
    })) as { session: SessionSummary };
    const run = fake.runs.at(-1)!;
    // Some history, then a message streaming in.
    run.push(sdk.init(`claude-${i}`));
    run.push(sdk.assistant(`h${i}`, [sdk.text(prose[(i + 1) % prose.length]!)]));
    run.push(
      sdk.assistant(`t${i}`, [sdk.toolUse(`toolu_${i}`, "Read", { file_path: "/work/a.ts" })]),
    );
    run.push(sdk.toolResult(`toolu_${i}`, "export const a = 1;"));
    feed(run, sdk.streamStart(`m${i}`), sdk.blockStart(0, "text"), sdk.delta(0, "Working"));
    live.push({ session, run, streamingItem: `m${i}:0` });
  }
  await new Promise((resolve) => setTimeout(resolve, 0));

  layoutStore.openView({ kind: "session", params: { id: live[0]!.session.id } }, "center");
  layoutStore.openView({ kind: "session", params: { id: live[1]!.session.id } }, "right");
  render(<Shell />);
  for (let i = 0; i < 5; i++) await frame();
});

afterAll(() => {
  cleanup();
  restoreLayout();
  layoutStore.closeView("center");
  layoutStore.closeView("right");
});

const [center, right] = [0, 1];
const shown = (i: number) => live[i]!;
/** What rendered since `since`: keys with a count that moved, and by how much. */
const changed = (since: Map<string, number>) =>
  Object.fromEntries(
    [...renders].flatMap(([k, n]) =>
      n !== (since.get(k) ?? 0) ? [[k, n - (since.get(k) ?? 0)]] : [],
    ),
  );

describe("50 sessions streaming (D13)", () => {
  it("mounts every session row and both open transcripts", () => {
    for (const { session } of live)
      expect(renders.get(`SessionNode:${session.id}`)).toBeGreaterThan(0);
    for (const i of [center, right]) {
      expect(renders.get(`item:${shown(i).streamingItem}`)).toBeGreaterThan(0);
    }
    expect(document.body.textContent).toContain("Working");
  });

  it("a frame of deltas for all 50 re-renders only the open transcripts' streaming items", async () => {
    const before = new Map(renders);
    for (let f = 0; f < FRAMES; f++) {
      // Several tokens a frame; the store applies them in one flush.
      for (const { run } of live)
        feed(run, sdk.delta(0, ` to`), sdk.delta(0, "k"), sdk.delta(0, `${f}`));
      await frame();
    }
    const centerId = shown(center).session.id;
    const rightId = shown(right).session.id;
    // Each open transcript renders its streaming item once per frame (its
    // view reads the whole transcript); nothing else renders at all.
    expect(changed(before)).toEqual({
      [`item:${shown(center).streamingItem}`]: FRAMES,
      [`item:${shown(right).streamingItem}`]: FRAMES,
      [`SessionView:${centerId}`]: FRAMES,
      [`SessionView:${rightId}`]: FRAMES,
    });
    expect(document.body.textContent).toContain(`tok${FRAMES - 1}`);
  });

  it("a delta for one session re-renders only that session's transcript", async () => {
    const before = new Map(renders);
    shown(right).run.push(sdk.delta(0, " alone"));
    await frame();
    expect(changed(before)).toEqual({
      [`item:${shown(right).streamingItem}`]: 1,
      [`SessionView:${shown(right).session.id}`]: 1,
    });
  });

  it("a turn ending re-renders only that session's row, view and transcript", async () => {
    const i = 7; // Not open in a pane.
    const before = new Map(renders);
    feed(
      shown(i).run,
      sdk.blockStop(0),
      sdk.assistant(`m${i}`, [sdk.text("Done")]),
      sdk.result(`r${i}`),
    );
    await frame();
    expect(changed(before)).toEqual({ [`SessionNode:${shown(i).session.id}`]: 1 });
    // The center session's turn ends too: its row, view and transcript items.
    const before2 = new Map(renders);
    feed(
      shown(center).run,
      sdk.blockStop(0),
      sdk.assistant(`m${center}`, [sdk.text("Done")]),
      sdk.result(`r${center}`),
    );
    await frame();
    const id = shown(center).session.id;
    const moved = Object.keys(changed(before2));
    // Its streaming item settles; the result is new. No other item re-renders.
    const mounted = moved.filter((k) => !before2.has(k));
    expect(mounted.length).toBeGreaterThan(0);
    expect(mounted.every((k) => k.startsWith("item:"))).toBe(true);
    expect(moved.filter((k) => before2.has(k)).sort()).toEqual(
      [`SessionNode:${id}`, `SessionView:${id}`, `item:${shown(center).streamingItem}`].sort(),
    );
  });

  it("a tool-call summary re-renders only that session's transcript: the new line, no other item", async () => {
    // Not open in a pane: nothing renders at all.
    const before = new Map(renders);
    shown(9).run.push(sdk.toolUseSummary("Read a.ts", ["toolu_9"], "sum-9"));
    await frame();
    expect(changed(before)).toEqual({});

    // Open in the center: its view takes the item, the summary line mounts
    // (folding the call it covers), and no other item renders.
    const before2 = new Map(renders);
    shown(center).run.push(sdk.toolUseSummary("Read a.ts", [`toolu_${center}`], "sum-c"));
    await frame();
    expect(changed(before2)).toEqual({
      [`SessionView:${shown(center).session.id}`]: 1,
      "item:summary:sum-c": 1,
    });
    expect(document.body.textContent).toContain("Read a.ts");
  });

  it("a subagent's progress re-renders only its own row and its line in its parent's transcript", async () => {
    const parent = shown(right);
    feed(
      parent.run,
      sdk.blockStop(0),
      sdk.assistant(`m${right}`, [sdk.text("Delegating")]),
      sdk.assistant(`ag${right}`, [
        sdk.toolUse("toolu_agent", "Agent", { description: "Look around", prompt: "Look" }),
      ]),
      sdk.taskStarted("agent-1", "toolu_agent", false),
    );
    for (let i = 0; i < 3; i++) await frame();
    const { sessions } = (await hub.call!("sessions.list", {})) as { sessions: SessionSummary[] };
    const sub = sessions.find((s) => s.parentId === parent.session.id)!;
    expect(renders.get(`Progress:${sub.id}`)).toBeGreaterThan(0);

    const report = (description: string, summary?: string) =>
      sdk.taskProgress("agent-1", "toolu_agent", { description, summary, lastToolName: "Grep" });
    const before = new Map(renders);
    parent.run.push(report("Searching for loaders"));
    await frame();
    // Its sidebar row (when its parent is unfolded) and its line; not its
    // parent's row, view or items, and no other session's anything.
    const first = changed(before);
    expect(first[`Progress:${sub.id}`]).toBe(1);
    expect(Object.keys(first).filter((k) => !k.endsWith(sub.id))).toEqual([]);
    expect(document.body.textContent).toContain("Searching for loaders");

    // Claude Code's written summary takes the line over.
    const before2 = new Map(renders);
    parent.run.push(report("Mapping the route loaders", "Mapping the route loaders"));
    await frame();
    const second = changed(before2);
    expect(second[`Progress:${sub.id}`]).toBe(1);
    expect(Object.keys(second).filter((k) => !k.endsWith(sub.id))).toEqual([]);
    expect(document.body.textContent).toContain("Mapping the route loaders");
    expect(document.body.textContent).not.toContain("Searching for loaders");
  });
});
