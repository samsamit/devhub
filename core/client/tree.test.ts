import { describe, expect, it } from "vite-plus/test";
import {
  createExpansionStore,
  createProjectsModeStore,
  createTreeStore,
  currentRoot,
  mergeTree,
  parseTreeKey,
  treeNavKey,
  type TreeNode,
  type TreeSnapshot,
  type TreeSource,
} from "./tree.ts";

const project = (id: string): TreeNode => ({ kind: "project", id, parent: null, label: id });
const under = (kind: string, id: string, parent: TreeNode | null, order?: number): TreeNode => ({
  kind,
  id,
  parent: parent && { kind: parent.kind, id: parent.id },
  order,
});

const p1 = project("p1");
const p2 = project("p2");
const ticket = under("ticket", "t1", p1);
const room = under("room", "r1", p1);
const s1 = under("session", "s1", p1);
const s2 = under("session", "s2", p1);
const ref = ({ kind, id }: TreeNode) => ({ kind, id });

const projects: TreeSnapshot = { nodes: [p1, p2] };
const sessions: TreeSnapshot = { nodes: [s1, s2] };

describe("mergeTree", () => {
  it("puts each node under its own parent, in source order", () => {
    const shape = mergeTree([
      { source: "sessions", order: 30, snapshot: sessions },
      { source: "projects", snapshot: projects },
      { source: "tickets", order: 10, snapshot: { nodes: [ticket] } },
    ]);
    expect(shape.roots).toEqual(["project:p1", "project:p2"]);
    expect(shape.children.get("project:p1")).toEqual(["ticket:t1", "session:s1", "session:s2"]);
    expect(shape.children.has("project:p2")).toBe(false);
  });

  it("moves a claimed node under its claimer; the first claim wins", () => {
    const shape = mergeTree([
      { source: "projects", snapshot: projects },
      {
        source: "tickets",
        order: 10,
        snapshot: {
          nodes: [ticket],
          claims: [
            { child: ref(room), parent: ref(ticket) },
            { child: ref(s2), parent: ref(ticket) },
          ],
        },
      },
      {
        source: "rooms",
        order: 20,
        snapshot: {
          nodes: [room],
          claims: [
            { child: ref(s1), parent: ref(room) },
            { child: ref(s2), parent: ref(room) },
          ],
        },
      },
      { source: "sessions", order: 30, snapshot: sessions },
    ]);
    expect(shape.children.get("project:p1")).toEqual(["ticket:t1"]);
    expect(shape.children.get("ticket:t1")).toEqual(["room:r1", "session:s2"]);
    expect(shape.children.get("room:r1")).toEqual(["session:s1"]);
  });

  it("ignores a claim whose parent or child is missing, so a switched-off feature's claims fall away", () => {
    const shape = mergeTree([
      { source: "projects", snapshot: projects },
      {
        source: "tickets",
        order: 10,
        snapshot: {
          nodes: [ticket],
          // rooms is off: its room isn't in the tree, so its members stay where they are.
          claims: [
            { child: ref(room), parent: ref(ticket) },
            { child: ref(s1), parent: { kind: "room", id: "r1" } },
          ],
        },
      },
      { source: "sessions", order: 30, snapshot: sessions },
    ]);
    expect(shape.children.get("project:p1")).toEqual(["ticket:t1", "session:s1", "session:s2"]);
  });

  it("drops a claim that would make a loop, and hides nodes whose parent is missing", () => {
    const a = under("a", "1", p1);
    const b = under("b", "1", a);
    const lost = under("session", "lost", project("gone"));
    const shape = mergeTree([
      { source: "projects", snapshot: projects },
      {
        source: "x",
        snapshot: { nodes: [a, b, lost], claims: [{ child: ref(a), parent: ref(b) }] },
      },
    ]);
    expect(shape.children.get("project:p1")).toEqual(["a:1"]);
    expect(shape.children.get("a:1")).toEqual(["b:1"]);
    expect([...shape.children.values()].flat()).not.toContain("session:lost");
  });

  it("hides a hidden node and what claims move under it, yet a claim to it still holds", () => {
    const filteredOut = { ...ticket, hidden: true };
    const shape = mergeTree([
      { source: "projects", snapshot: projects },
      {
        source: "tickets",
        order: 10,
        snapshot: {
          nodes: [filteredOut],
          claims: [
            { child: ref(room), parent: ref(ticket) },
            { child: ref(s1), parent: ref(ticket) },
          ],
        },
      },
      {
        source: "rooms",
        order: 20,
        snapshot: { nodes: [room], claims: [{ child: ref(s2), parent: ref(room) }] },
      },
      { source: "sessions", order: 30, snapshot: sessions },
    ]);
    expect(shape.children.get("project:p1")).toBeUndefined();
    expect(shape.parents.has("ticket:t1")).toBe(false);
    expect(shape.parents.has("session:s1")).toBe(false);
    expect(shape.parents.has("session:s2")).toBe(false);
  });

  it("never moves a node that keeps its place; one that keeps in view goes only where it shows", () => {
    const filteredOut = under("ticket", "t2", p1);
    const shape = mergeTree([
      { source: "projects", snapshot: projects },
      {
        source: "tickets",
        order: 10,
        snapshot: {
          nodes: [ticket, { ...filteredOut, hidden: true }],
          claims: [
            { child: ref(s1), parent: ref(ticket) },
            { child: ref(s2), parent: ref(filteredOut) },
            { child: { kind: "session", id: "s3" }, parent: ref(ticket) },
            { child: { kind: "session", id: "s4" }, parent: ref(filteredOut) },
          ],
        },
      },
      {
        source: "sessions",
        order: 30,
        snapshot: {
          nodes: [
            // The person's group wins over the ticket's claim.
            { ...s1, parent: { kind: "group", id: "g" }, keep: "place" },
            { kind: "group", id: "g", parent: ref(p1) },
            // Needs the person: stays in view while its ticket is filtered out ...
            { ...s2, keep: "view" },
            // ... and goes under a ticket that shows.
            { ...under("session", "s3", p1), keep: "view" },
            under("session", "s4", p1),
          ],
        },
      },
    ]);
    expect(shape.children.get("project:p1")).toEqual(["ticket:t1", "group:g", "session:s2"]);
    expect(shape.children.get("ticket:t1")).toEqual(["session:s3"]);
    expect(shape.children.get("group:g")).toEqual(["session:s1"]);
    expect(shape.parents.has("session:s4")).toBe(false);
  });

  it("draws no rows under a node that folds, yet keeps them in the tree and in view (T-81)", () => {
    const sub = under("session", "sub", s1);
    const shape = mergeTree([
      { source: "projects", snapshot: projects },
      {
        source: "rooms",
        order: 20,
        snapshot: {
          nodes: [{ ...room, folds: true }],
          claims: [
            { child: ref(s1), parent: ref(room) },
            { child: ref(s2), parent: ref(room) },
          ],
        },
      },
      // s2 waits for the person: it stays with its room, folded in, not out in the project.
      { source: "sessions", order: 30, snapshot: { nodes: [s1, { ...s2, keep: "view" }, sub] } },
    ]);
    expect(shape.children.get("project:p1")).toEqual(["room:r1"]);
    expect(shape.children.has("room:r1")).toBe(false);
    expect(shape.parents.get("session:s2")).toBe("room:r1");
    expect([...shape.folded].sort()).toEqual(["session:s1", "session:s2", "session:sub"]);
  });

  it("moves a room that needs the person out of a hidden ticket, its members with it (T-81)", () => {
    const shape = mergeTree([
      { source: "projects", snapshot: projects },
      {
        source: "tickets",
        order: 10,
        snapshot: {
          nodes: [{ ...ticket, hidden: true }],
          claims: [{ child: ref(room), parent: ref(ticket) }],
        },
      },
      {
        source: "rooms",
        order: 20,
        snapshot: {
          nodes: [{ ...room, folds: true, keep: "view" }],
          claims: [{ child: ref(s2), parent: ref(room) }],
        },
      },
      { source: "sessions", order: 30, snapshot: { nodes: [{ ...s2, keep: "view" }] } },
    ]);
    expect(shape.children.get("project:p1")).toEqual(["room:r1"]);
    expect(shape.parents.get("session:s2")).toBe("room:r1");
  });

  it("moves keep-view nodes back at any depth, past one that already shows", () => {
    // A chain of four keep-view nodes, each under a hidden one; and one under a shown keeper.
    const nodes: TreeNode[] = [p1];
    const claims = [];
    let above: TreeNode = p1;
    for (const n of [1, 2, 3, 4]) {
      const hidden = { ...under("h", `${n}`, above), hidden: true };
      const keeper = { ...under("k", `${n}`, p1), keep: "view" as const };
      nodes.push(hidden, keeper);
      claims.push({ child: ref(keeper), parent: ref(hidden) });
      above = keeper;
    }
    const keptRoom = { ...room, keep: "view" as const };
    const inside = { ...under("h", "in", room), hidden: true };
    nodes.push(ticket, keptRoom, inside, { ...s1, keep: "view" });
    claims.push({ child: ref(room), parent: ref(ticket) }, { child: ref(s1), parent: ref(inside) });
    const shape = mergeTree([{ source: "all", snapshot: { nodes, claims } }]);
    for (const n of [1, 2, 3, 4]) expect(shape.parents.get(`k:${n}`)).toBe("project:p1");
    expect(shape.parents.get("room:r1")).toBe("ticket:t1");
    expect(shape.parents.get("session:s1")).toBe("project:p1");
  });

  it("keeps the folded set while nothing in it changes (D13)", () => {
    const sources = [
      { source: "projects", snapshot: projects },
      {
        source: "rooms",
        snapshot: {
          nodes: [{ ...room, folds: true }],
          claims: [{ child: ref(s1), parent: ref(room) }],
        },
      },
      { source: "sessions", snapshot: sessions },
    ];
    const first = mergeTree(sources);
    expect(mergeTree(sources, first).folded).toBe(first.folded);
  });

  it("keeps an outside node out of the roots, with what it claims under it in view (T-65)", () => {
    const helpers: TreeNode = { kind: "lead.helpers", id: "lead", parent: null, outside: true };
    const shape = mergeTree([
      { source: "projects", snapshot: projects },
      {
        source: "tickets",
        order: 10,
        snapshot: { nodes: [ticket], claims: [{ child: ref(s1), parent: ref(ticket) }] },
      },
      {
        source: "sessions",
        order: 30,
        snapshot: { nodes: [s1, { ...s2, keep: "view" }, under("session", "s3", p1)] },
      },
      {
        source: "lead",
        order: 50,
        snapshot: {
          nodes: [helpers],
          claims: [
            // The ticket's claim came first.
            { child: ref(s1), parent: ref(helpers) },
            // Needs the person: stays under the outside node, which shows elsewhere.
            { child: ref(s2), parent: ref(helpers) },
          ],
        },
      },
    ]);
    expect(shape.roots).toEqual(["project:p1", "project:p2"]);
    expect(shape.children.get("lead.helpers:lead")).toEqual(["session:s2"]);
    expect(shape.children.get("ticket:t1")).toEqual(["session:s1"]);
    expect(shape.children.get("project:p1")).toEqual(["ticket:t1", "session:s3"]);
    expect(shape.parents.get("session:s2")).toBe("lead.helpers:lead");
  });

  it("lets a node's own order sink it below other sources' nodes", () => {
    const done = under("tickets.done", "p1", p1, 90);
    const shape = mergeTree([
      { source: "projects", snapshot: projects },
      { source: "tickets", order: 10, snapshot: { nodes: [ticket, done] } },
      { source: "sessions", order: 30, snapshot: sessions },
    ]);
    expect(shape.children.get("project:p1")).toEqual([
      "ticket:t1",
      "session:s1",
      "session:s2",
      "tickets.done:p1",
    ]);
  });

  it("keeps an unchanged parent's list and the roots as they were", () => {
    const first = mergeTree([
      { source: "projects", snapshot: projects },
      { source: "sessions", snapshot: sessions },
    ]);
    const s3 = under("session", "s3", p2);
    const next = mergeTree(
      [
        { source: "projects", snapshot: projects },
        { source: "sessions", snapshot: { nodes: [s1, s2, s3] } },
      ],
      first,
    );
    expect(next.roots).toBe(first.roots);
    expect(next.children.get("project:p1")).toBe(first.children.get("project:p1"));
    expect(next.children.get("project:p2")).toEqual(["session:s3"]);
  });

  it("lists the sources that load or failed", () => {
    const retry = () => {};
    const shape = mergeTree([
      { source: "a", snapshot: { nodes: [], load: { state: "loading" } } },
      { source: "b", snapshot: { nodes: [], load: { state: "error", message: "no", retry } } },
      { source: "c", snapshot: { nodes: [], load: { state: "ready" } } },
    ]);
    expect(shape.loads.map((l) => [l.source, l.load.state])).toEqual([
      ["a", "loading"],
      ["b", "error"],
    ]);
  });
});

describe("createTreeStore", () => {
  it("rebuilds only when a source's snapshot changes, and starts the sources", () => {
    let snapshot: TreeSnapshot = projects;
    const listeners = new Set<() => void>();
    let started = 0;
    const source: TreeSource = {
      id: "projects",
      subscribe: (l) => {
        listeners.add(l);
        return () => void listeners.delete(l);
      },
      getSnapshot: () => snapshot,
      start: () => {
        started++;
        return () => started--;
      },
    };
    const store = createTreeStore([source]);
    const first = store.getState();
    expect(store.getState()).toBe(first);
    let woke = 0;
    const off = store.subscribe(() => woke++);
    snapshot = { nodes: [p1] };
    for (const l of listeners) l();
    expect(woke).toBe(1);
    expect(store.getState().roots).toEqual(["project:p1"]);
    off();
    expect(listeners.size).toBe(0);
    const stop = store.start();
    expect(started).toBe(1);
    stop();
    expect(started).toBe(0);
  });
});

describe("remembered state", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
  };

  it("keeps expansion per node across page loads", () => {
    const storage = memory();
    const a = createExpansionStore(storage);
    a.set("ticket:t1", true);
    expect(createExpansionStore(storage).get("ticket:t1")).toBe(true);
    a.forget(["ticket:t1"]);
    expect(createExpansionStore(storage).get("ticket:t1")).toBeUndefined();
  });

  it("keeps the projects mode, all at once by default", () => {
    const storage = memory();
    const mode = createProjectsModeStore(storage);
    expect(mode.get()).toEqual({ mode: "all", current: null });
    mode.set({ mode: "one", current: "project:p2" });
    expect(createProjectsModeStore(storage).get()).toEqual({ mode: "one", current: "project:p2" });
  });

  it("shows the chosen root while it is there, else the first", () => {
    expect(currentRoot(["project:a", "project:b"], "project:b")).toBe("project:b");
    expect(currentRoot(["project:a"], "project:b")).toBe("project:a");
    expect(currentRoot([], null)).toBeNull();
  });
});

describe("treeNavKey and keys", () => {
  const rows = [
    { node: "project:p", level: 0, expanded: true },
    { node: "ticket:t", level: 1, expanded: false },
    { node: "session:s", level: 1, expanded: null },
  ];

  it("moves, opens and closes rows", () => {
    expect(treeNavKey(rows, "project:p", "ArrowDown")).toEqual({ type: "focus", node: "ticket:t" });
    expect(treeNavKey(rows, "ticket:t", "ArrowRight")).toEqual({
      type: "expand",
      node: "ticket:t",
    });
    expect(treeNavKey(rows, "session:s", "ArrowLeft")).toEqual({
      type: "focus",
      node: "project:p",
    });
    expect(treeNavKey(rows, "project:p", "ArrowLeft")).toEqual({
      type: "collapse",
      node: "project:p",
    });
    expect(treeNavKey(rows, "project:p", "End")).toEqual({ type: "focus", node: "session:s" });
    expect(treeNavKey(rows, "project:p", "x")).toBeNull();
  });

  it("parses keys whose ids hold colons", () => {
    expect(parseTreeKey("sessions.group:a:b")).toEqual({ kind: "sessions.group", id: "a:b" });
    expect(parseTreeKey("nope")).toBeNull();
  });
});

describe("revealInTree", () => {
  it("opens the node's ancestors and, in one-project mode, shows its project", async () => {
    const { revealInTree, showTree, treeExpansion, projectsMode } = await import("./tree.ts");
    const snapshot: TreeSnapshot = {
      nodes: [p1, p2, ticket, under("session", "s9", p2)],
      claims: [{ child: { kind: "session", id: "s1" }, parent: ref(ticket) }],
    };
    const store = createTreeStore([
      { id: "x", subscribe: () => () => {}, getSnapshot: () => snapshot },
      { id: "y", subscribe: () => () => {}, getSnapshot: () => sessions },
    ]);
    const stop = showTree(store);
    projectsMode.set({ mode: "one", current: "project:p2" });
    expect(revealInTree("session:s1")).toBe(true);
    expect(treeExpansion.get("ticket:t1")).toBe(true);
    expect(treeExpansion.get("project:p1")).toBe(true);
    expect(projectsMode.get().current).toBe("project:p1");
    expect(revealInTree("session:nope")).toBe(false);
    stop();
    expect(revealInTree("session:s1")).toBe(false);
    projectsMode.set({ mode: "all", current: null });
  });

  it("says whether a node shows in the tree on screen, unknown with none", async () => {
    const { revealInTree, showTree, treeShows } = await import("./tree.ts");
    const store = createTreeStore([
      {
        id: "x",
        subscribe: () => () => {},
        getSnapshot: () => ({
          nodes: [p1, { ...ticket, hidden: true }, s1],
          claims: [{ child: ref(s1), parent: ref(ticket) }],
        }),
      },
    ]);
    const stop = showTree(store);
    expect(treeShows("project:p1")).toBe(true);
    expect(treeShows("session:s1")).toBe(false);
    stop();
    // A node folded into its parent has no row of its own.
    const folding = createTreeStore([
      {
        id: "y",
        subscribe: () => () => {},
        getSnapshot: () => ({
          nodes: [p1, { ...room, folds: true }, s1],
          claims: [{ child: ref(s1), parent: ref(room) }],
        }),
      },
    ]);
    const done = showTree(folding);
    expect(treeShows("room:r1")).toBe(true);
    expect(treeShows("session:s1")).toBe(false);
    expect(revealInTree("session:s1")).toBe(false);
    done();
    expect(treeShows("project:p1")).toBeUndefined();
  });
});

describe("expansion storage", () => {
  it("reads only well-formed saved choices and survives broken storage", () => {
    const saved = new Map([["dev-hub.sidebar.expanded", '{"a:1":false,"x":1}']]);
    const store = createExpansionStore({
      getItem: (k) => saved.get(k) ?? null,
      setItem: (k, v) => void saved.set(k, v),
    });
    expect(store.get("a:1")).toBe(false);
    expect(store.get("x")).toBeUndefined();
    const broken = createExpansionStore({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    broken.set("project:p1", false);
    expect(broken.get("project:p1")).toBe(false);
    expect(createExpansionStore(null).get("x")).toBeUndefined();
  });
});

it("keeps the loads list while every source stays in the same state", () => {
  const loading = (): TreeSnapshot => ({ nodes: [], load: { state: "loading" } });
  const first = mergeTree([{ source: "a", snapshot: loading() }]);
  const next = mergeTree([{ source: "a", snapshot: loading() }], first);
  expect(next.loads).toBe(first.loads);
  const ready = mergeTree([{ source: "a", snapshot: { nodes: [] } }], next);
  expect(ready.loads).toEqual([]);
});
