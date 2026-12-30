import { expect, it, vi } from "vite-plus/test";
import { collectFeatureUis } from "./discovery.ts";
import { itemActionsFor } from "./item-actions.ts";
import type { ReactNode } from "react";
import { defineFeatureUi, type FeatureView, type SidebarSection } from "./feature-ui.ts";

const section = (id: string, order?: number): SidebarSection => ({
  id,
  title: id,
  order,
  Section: () => null,
});
const view = (kind: string): FeatureView => ({ kind, title: () => kind, View: () => null });
const path = (name: string) => `../../features/${name}/ui/index.tsx`;

it("collects only enabled features, sidebar sections by order then enabled order", () => {
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({ sidebar: [section("a1", 10)], views: [view("a")] }),
      [path("b")]: defineFeatureUi({ sidebar: [section("b1"), section("b2", 10)] }),
      [path("off")]: defineFeatureUi({ sidebar: [section("off1", -5)], views: [view("off")] }),
    },
    ["b", "a", "no-ui"],
  );
  expect(ui.sidebar.map((s) => s.id)).toEqual(["b1", "b2", "a1"]);
  expect([...ui.views.keys()]).toEqual(["a"]);
});

it("keeps the first feature's view when two claim the same kind", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const first = view("same");
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({ views: [first] }),
      [path("b")]: defineFeatureUi({ views: [view("same")] }),
    },
    ["a", "b"],
  );
  expect(ui.views.get("same")).toBe(first);
  expect(warn).toHaveBeenCalledOnce();
  warn.mockRestore();
});

it("collects the enabled features' background components", () => {
  const watch = () => null;
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({ background: [watch] }),
      [path("off")]: defineFeatureUi({ background: [() => null] }),
    },
    ["a"],
  );
  expect(ui.background).toEqual([watch]);
});

it("takes the start view of the first enabled feature that has one", () => {
  const start = { kind: "b.home", params: {} };
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({}),
      [path("b")]: defineFeatureUi({ startView: start }),
      [path("c")]: defineFeatureUi({ startView: { kind: "c", params: {} } }),
      [path("off")]: defineFeatureUi({ startView: { kind: "off", params: {} } }),
    },
    ["a", "b", "c"],
  );
  expect(ui.startView).toBe(start);
  expect(collectFeatureUis({ [path("off")]: defineFeatureUi({}) }, []).startView).toBeUndefined();
});

it("collects the enabled features' badges by the item kind they go on", () => {
  const first = () => null;
  const second = () => null;
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({ badges: [{ on: "session", Badge: first }] }),
      [path("b")]: defineFeatureUi({
        badges: [
          { on: "session", Badge: second },
          { on: "project", Badge: first },
        ],
      }),
      [path("off")]: defineFeatureUi({ badges: [{ on: "session", Badge: () => null }] }),
    },
    ["b", "a"],
  );
  expect(ui.badges.get("session")).toEqual([second, first]);
  expect(ui.badges.get("project")).toEqual([first]);
  expect(collectFeatureUis({}, []).badges.size).toBe(0);
});

it("collects items' requests and control by their kind; the first running feature naming one wins", () => {
  const entry = { on: "session", read: () => [], subscribe: () => () => {}, Request: () => null };
  const control = { on: "session", Control: () => null };
  const ui = collectFeatureUis(
    {
      [path("off")]: defineFeatureUi({ requests: [{ ...entry }], controls: [{ ...control }] }),
      [path("a")]: defineFeatureUi({ requests: [entry], controls: [control] }),
      [path("b")]: defineFeatureUi({ requests: [{ ...entry }], controls: [{ ...control }] }),
    },
    ["a", "b"],
  );
  expect(ui.requests.get("session")).toBe(entry);
  expect(ui.requests.size).toBe(1);
  expect(ui.controls.get("session")).toBe(control);
});

it("collects the enabled features' item menu entries by kind and order (T-38)", () => {
  const entry = (order?: number) => ({ on: "session", order, actions: () => [] });
  const [late, early, off] = [entry(20), entry(5), entry(0)];
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({ itemActions: [late] }),
      [path("b")]: defineFeatureUi({ itemActions: [early] }),
      [path("off")]: defineFeatureUi({ itemActions: [off] }),
    },
    ["a", "b"],
  );
  expect(ui.itemActions.get("session")).toEqual([early, late]);
  expect(collectFeatureUis({}, []).itemActions.size).toBe(0);
});

it("lists one item's entries feature by feature, each after a separator, none when empty", () => {
  const open = { type: "item" as const, label: "Open", onSelect: () => {} };
  const entries = [
    { on: "session", actions: (id: string) => (id === "a" ? [open] : []) },
    { on: "session", actions: () => [] },
  ];
  expect(itemActionsFor(entries, "a")).toEqual([{ type: "separator" }, open]);
  expect(itemActionsFor(entries, "b")).toEqual([]);
});

it("collects the enabled features' tabs by item kind and order, a taken id ignored", () => {
  const tab = (id: string, order?: number) => ({
    on: "ticket",
    id,
    label: id,
    order,
    Panel: () => null,
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({
        tabs: [tab("a.late", 40), { ...tab("a.other"), on: "room" }],
      }),
      [path("b")]: defineFeatureUi({ tabs: [tab("b.early", 30), tab("a.late", 5)] }),
      [path("off")]: defineFeatureUi({ tabs: [tab("off.tab", 0)] }),
    },
    ["a", "b"],
  );
  expect(ui.tabs.get("ticket")?.map((t) => t.id)).toEqual(["b.early", "a.late"]);
  expect(ui.tabs.get("room")?.map((t) => t.id)).toEqual(["a.other"]);
  expect(warn).toHaveBeenCalledOnce();
  warn.mockRestore();
});

it("collects the sidebar's top rows by order, only from enabled features", () => {
  const row = (id: string, order?: number) => ({ id, order, Row: () => null });
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({ sidebarTop: [row("a.after", 10), row("a.search", -10)] }),
      [path("b")]: defineFeatureUi({ sidebarTop: [row("b.chat", 20), row("b.first", 10)] }),
      [path("off")]: defineFeatureUi({ sidebarTop: [row("off.row", -50)] }),
    },
    ["b", "a"],
  );
  expect(ui.sidebarTop.map((r) => r.id)).toEqual(["a.search", "b.first", "a.after", "b.chat"]);
  expect(collectFeatureUis({}, []).sidebarTop).toEqual([]);
});

it("collects the sidebar's foot rows by order, only from enabled features", () => {
  const row = (id: string, order?: number) => ({ id, order, Row: () => null });
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({ sidebarFoot: [row("a.late", 20)] }),
      [path("b")]: defineFeatureUi({ sidebarFoot: [row("b.early", 10)] }),
      [path("off")]: defineFeatureUi({ sidebarFoot: [row("off.row", 0)] }),
    },
    ["a", "b"],
  );
  expect(ui.sidebarFoot.map((r) => r.id)).toEqual(["b.early", "a.late"]);
  expect(collectFeatureUis({}, []).sidebarFoot).toEqual([]);
});

it("merges the running features' tree parts; the first to name a row kind keeps it", () => {
  const source = (id: string) => ({
    id,
    subscribe: () => () => {},
    getSnapshot: () => ({ nodes: [] }),
  });
  const Row = () => null;
  const Other = () => null;
  const Wrap = ({ children }: { children: ReactNode }) => children;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({
        sidebarTree: {
          sources: [source("a.nodes")],
          rows: [{ kind: "ticket", Row }],
          rootActions: [{ on: "project", order: 20, actions: () => [] }],
          Wrap,
        },
      }),
      [path("b")]: defineFeatureUi({
        sidebarTree: {
          sources: [source("b.nodes")],
          rows: [{ kind: "ticket", Row: Other }],
          rootActions: [{ on: "project", order: 10, actions: () => [] }],
        },
      }),
      [path("off")]: defineFeatureUi({ sidebarTree: { sources: [source("off.nodes")] } }),
    },
    ["a", "b"],
  );
  expect(ui.tree.sources.map((s) => s.id)).toEqual(["a.nodes", "b.nodes"]);
  expect(ui.tree.rows.get("ticket")).toBe(Row);
  expect(ui.tree.rootActions.map((a) => a.order)).toEqual([10, 20]);
  expect(ui.tree.wraps).toEqual([Wrap]);
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});
