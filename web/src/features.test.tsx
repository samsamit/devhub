// @vitest-environment happy-dom
// Only the features the server runs register their UI; the build holds them all.
// A feature switched on or off while dev-hub runs adds or drops its UI at once.

import {
  createLayoutStore,
  defineFeatureUi,
  useBadges,
  useItemControl,
  useItemRequests,
  useToolViews,
  type FeatureUi,
  type HubEvent,
  type HubListener,
} from "@dev-hub/core/client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  applyRunningFeatures,
  dropRemovedViews,
  followFeatureUis,
  installedUis,
  loadShellUi,
  registerFeatureUis,
  shellUi as initialUi,
  useShellUi,
} from "./features.ts";
import * as features from "./features.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  registerFeatureUis([]);
});

const nameOf = (path: string) => path.split("/").at(-3)!;
const withViews = Object.entries(installedUis).filter(([, ui]) => (ui.views ?? []).length > 0);
const kinds = (ui: FeatureUi) => (ui.views ?? []).map((v) => v.kind);
/** The live binding, as components read it. */
const ui = () => features.shellUi;

it("registers nothing until the server says what runs", () => {
  expect(initialUi.sidebar).toEqual([]);
  expect(initialUi.views.size).toBe(0);
});

it.skipIf(withViews.length < 2)("leaves a switched-off feature's views and sections out", () => {
  const [[offPath, off], ...on] = withViews as [[string, FeatureUi], ...[string, FeatureUi][]];
  registerFeatureUis(on.map(([path]) => nameOf(path)));
  for (const kind of kinds(off)) expect(ui().views.has(kind), kind).toBe(false);
  for (const section of off.sidebar ?? []) {
    expect(ui().sidebar.map((s) => s.id)).not.toContain(section.id);
  }
  for (const [, u] of on) for (const kind of kinds(u)) expect(ui().views.has(kind)).toBe(true);
  registerFeatureUis([nameOf(offPath)]);
  for (const kind of kinds(off)) expect(ui().views.has(kind)).toBe(true);
});

it("asks the server (hub.features) which features run", async () => {
  const [path, u] = withViews[0] ?? [];
  const fetch = vi.fn(async () =>
    Response.json({ ok: true, output: { features: path ? [{ name: nameOf(path) }] : [] } }),
  );
  vi.stubGlobal("fetch", fetch);
  await loadShellUi();
  expect(fetch).toHaveBeenCalledWith("/api/verbs/hub.features", expect.anything());
  expect([...ui().views.keys()]).toEqual(u ? kinds(u) : []);
});

/** A fake event socket: `send` delivers an event, `reconnect` a reconnect. */
function fakeHub() {
  let listener: HubListener | undefined;
  const listen = (l: HubListener) => {
    listener = l;
    return () => void (listener = undefined);
  };
  return {
    listen,
    send: (event: HubEvent) => act(() => listener?.onEvent(event)),
    reconnect: () => listener?.onReconnect?.(),
    listening: () => listener !== undefined,
  };
}

const [featurePath, featureUi] = withViews[0] ?? [];

it.skipIf(!featureUi)("registers a feature's UI when the hub.features event says it runs", () => {
  const name = nameOf(featurePath!);
  const hub = fakeHub();
  const store = createLayoutStore(null);
  function Kinds() {
    return <p>{[...useShellUi().views.keys()].join(",") || "none"}</p>;
  }
  render(<Kinds />);
  expect(screen.getByText("none")).toBeTruthy();
  const stop = followFeatureUis(hub.listen, store);
  hub.send({ type: "hub.features", features: [{ name, description: "On." }] });
  expect(screen.getByText(kinds(featureUi!).join(","))).toBeTruthy();
  hub.send({ type: "hub.features", features: [] });
  expect(screen.getByText("none")).toBeTruthy();
  hub.send({ type: "hub.features", features: "not a list" }); // Ignored.
  expect(screen.getByText("none")).toBeTruthy();
  stop();
  expect(hub.listening()).toBe(false);
});

it.skipIf(!featureUi)("closes the views of a feature that stopped and keeps the others", () => {
  const name = nameOf(featurePath!);
  const store = createLayoutStore(null);
  const kind = kinds(featureUi!)[0]!;
  applyRunningFeatures([name], store);
  store.openView({ kind, params: {} }, "right");
  store.openView({ kind: "unknown.kind", params: {} }, "center");
  applyRunningFeatures([name], store); // Nothing stopped: an unknown kind stays as it was.
  expect(store.getState().views.right).toEqual({ kind, params: {} });
  store.closeView("center");
  store.openView({ kind, params: { id: "1" } }, "center");
  applyRunningFeatures([], store);
  expect(store.getState().views).toEqual({ center: null, right: null });
});

it("closes a saved layout's views of kinds this build no longer has, at start-up", () => {
  const saved = JSON.stringify({
    views: {
      center: { kind: "projects", params: {} },
      right: { kind: "kept.kind", params: { id: "1" } },
    },
  });
  const store = createLayoutStore({ getItem: () => saved, setItem: () => {} });
  const installed = {
    "../../features/kept/ui/index.tsx": defineFeatureUi({
      views: [{ kind: "kept.kind", title: () => "Kept", View: () => null }],
    }),
  };
  dropRemovedViews(store, installed);
  // The moved view is gone; an installed feature's stays, running or not.
  expect(store.getState().views).toEqual({
    center: null,
    right: { kind: "kept.kind", params: { id: "1" } },
  });
  // The shell's own views stay too.
  store.openView({ kind: "hub.agent", params: { agent: "lead" } }, "center");
  dropRemovedViews(store, installed);
  expect(store.getState().views.center?.kind).toBe("hub.agent");
});

it("no installed feature still has a view that moved into Settings", () => {
  const kinds = Object.values(installedUis).flatMap((ui) => (ui.views ?? []).map((v) => v.kind));
  for (const moved of ["projects", "schedule", "lead.notes", "lead.projects"]) {
    expect(kinds).not.toContain(moved);
  }
});

it("reads the running features again after a lost connection", async () => {
  const [path, u] = withViews[0] ?? [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ ok: true, output: { features: path ? [{ name: nameOf(path) }] : [] } }),
    ),
  );
  const hub = fakeHub();
  followFeatureUis(hub.listen, createLayoutStore(null));
  hub.reconnect();
  await vi.waitFor(() => expect([...ui().views.keys()]).toEqual(u ? kinds(u) : []));
});

const withStart = Object.entries(installedUis).find(([, u]) => u.startView);
const otherWithViews = withViews.find(([path]) => path !== withStart?.[0]);

it.skipIf(!withStart || !otherWithViews)(
  "shows the start view in a center a stopped feature's view emptied",
  () => {
    const [startPath, startUi] = withStart!;
    const [otherPath, otherUi] = otherWithViews!;
    const store = createLayoutStore(null);
    applyRunningFeatures([nameOf(startPath), nameOf(otherPath)], store);
    store.openView({ kind: kinds(otherUi)[0]!, params: {} }, "center");
    applyRunningFeatures([nameOf(startPath)], store);
    expect(store.getState().views.center).toEqual(startUi.startView);
  },
);

it("doesn't apply a list read on reconnect over a newer event", async () => {
  let answer: (r: Response) => void = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
  );
  const hub = fakeHub();
  followFeatureUis(hub.listen, createLayoutStore(null));
  hub.reconnect();
  const name = featurePath ? nameOf(featurePath) : "none";
  hub.send({ type: "hub.features", features: [{ name, description: "Newer." }] });
  const newer = [...ui().views.keys()];
  answer(Response.json({ ok: true, output: { features: [] } })); // The older list.
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect([...ui().views.keys()]).toEqual(newer);
});

it("adds and drops a feature's badges as it is switched on and off", () => {
  const fake = "../../features/fake-badge/ui/index.tsx";
  const Badge = ({ id }: { id: string }) => <span>mark {id}</span>;
  installedUis[fake] = defineFeatureUi({ badges: [{ on: "session", Badge }] });
  try {
    const hub = fakeHub();
    let renders = 0;
    function Outlet() {
      const badges = useBadges("session");
      renders += 1;
      return (
        <p>{badges.length > 0 ? badges.map((B, i) => <B key={i} id="s1" passive />) : "none"}</p>
      );
    }
    render(<Outlet />);
    expect(screen.getByText("none")).toBeTruthy();
    const stop = followFeatureUis(hub.listen, createLayoutStore(null));
    hub.send({ type: "hub.features", features: [{ name: "fake-badge", description: "On." }] });
    expect(screen.getByText("mark s1")).toBeTruthy();
    // A registration that leaves the badges as they were (another switch, a reconnect) re-renders no outlet.
    const before = renders;
    hub.send({ type: "hub.features", features: [{ name: "fake-badge", description: "Again." }] });
    expect(renders).toBe(before);
    hub.send({ type: "hub.features", features: [] });
    expect(screen.getByText("none")).toBeTruthy();
    stop();
  } finally {
    delete installedUis[fake];
  }
});

it("adds and drops what shows an item's requests as its feature is switched on and off", () => {
  const fake = "../../features/fake-requests/ui/index.tsx";
  const Request = ({ request }: { request: string }) => <span>asks {request}</span>;
  installedUis[fake] = defineFeatureUi({
    requests: [
      {
        on: "session",
        read: () => [{ key: "q1", since: "", wants: "answer" }],
        subscribe: () => () => {},
        Request,
      },
    ],
  });
  try {
    const hub = fakeHub();
    let renders = 0;
    function Outlet() {
      const requests = useItemRequests("session");
      renders += 1;
      if (!requests) return <p>none</p>;
      return requests
        .read("s1")
        .map(({ key }) => <requests.Request key={key} id="s1" request={key} />);
    }
    render(<Outlet />);
    expect(screen.getByText("none")).toBeTruthy();
    const stop = followFeatureUis(hub.listen, createLayoutStore(null));
    hub.send({ type: "hub.features", features: [{ name: "fake-requests", description: "On." }] });
    expect(screen.getByText("asks q1")).toBeTruthy();
    const before = renders;
    hub.send({
      type: "hub.features",
      features: [{ name: "fake-requests", description: "Again." }],
    });
    expect(renders).toBe(before);
    hub.send({ type: "hub.features", features: [] });
    expect(screen.getByText("none")).toBeTruthy();
    stop();
  } finally {
    delete installedUis[fake];
  }
});

it("adds and drops the control for an item as its feature is switched on and off", () => {
  const fake = "../../features/fake-control/ui/index.tsx";
  installedUis[fake] = defineFeatureUi({
    controls: [{ on: "session", Control: ({ id }) => <span>runs {id}</span> }],
  });
  try {
    const hub = fakeHub();
    function Outlet() {
      const Control = useItemControl("session");
      return Control ? <Control id="s1" /> : <p>none</p>;
    }
    render(<Outlet />);
    expect(screen.getByText("none")).toBeTruthy();
    const stop = followFeatureUis(hub.listen, createLayoutStore(null));
    hub.send({ type: "hub.features", features: [{ name: "fake-control", description: "On." }] });
    expect(screen.getByText("runs s1")).toBeTruthy();
    hub.send({ type: "hub.features", features: [] });
    expect(screen.getByText("none")).toBeTruthy();
    stop();
  } finally {
    delete installedUis[fake];
  }
});

it("adds and drops a feature's tool views as it is switched on and off", () => {
  const fake = "../../features/fake-tool/ui/index.tsx";
  const View = ({ input }: { input: Record<string, unknown> }) => (
    <span>card {String(input.x)}</span>
  );
  installedUis[fake] = defineFeatureUi({ toolViews: [{ verb: "fake-tool.make", View }] });
  try {
    const hub = fakeHub();
    function Outlet() {
      const V = useToolViews().get("fake-tool.make");
      return <p>{V ? <V input={{ x: 1 }} result={null} status="running" /> : "none"}</p>;
    }
    render(<Outlet />);
    const stop = followFeatureUis(hub.listen, createLayoutStore(null));
    hub.send({ type: "hub.features", features: [{ name: "fake-tool", description: "On." }] });
    expect(screen.getByText("card 1")).toBeTruthy();
    hub.send({ type: "hub.features", features: [] });
    expect(screen.getByText("none")).toBeTruthy();
    stop();
  } finally {
    delete installedUis[fake];
  }
});
