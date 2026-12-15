// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { CustomisationItem } from "../customisation.ts";
import {
  applyCustomised,
  customisationKey,
  customisationStore,
  hear,
  loadCustomisations,
  useCustomisation,
} from "./customisations.ts";
import { emptyState } from "./store.ts";

const item = (patch: Partial<CustomisationItem> = {}): CustomisationItem => ({
  feature: "demo",
  name: "card",
  project: "p1",
  label: "Card",
  description: "What a card shows.",
  schema: { dense: { kind: "boolean" } },
  document: { dense: false },
  default: { dense: false },
  set: false,
  setAside: null,
  stale: [],
  parts: [],
  subjects: [],
  labels: {},
  ...patch,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("applyCustomised", () => {
  it("keeps one item per project, feature and name, replaced by each event", () => {
    const a = item();
    const b = item({ project: "p2" });
    let state = applyCustomised(emptyState, { type: "hub.customised", customisation: a });
    state = applyCustomised(state, { type: "hub.customised", customisation: b });
    expect(state.ids).toEqual([
      customisationKey("p1", "demo", "card"),
      customisationKey("p2", "demo", "card"),
    ]);
    const changed = item({ document: { dense: true }, set: true });
    const next = applyCustomised(state, { type: "hub.customised", customisation: changed });
    expect(next.items.get(customisationKey("p1", "demo", "card"))).toBe(changed);
    expect(next.items.get(customisationKey("p2", "demo", "card"))).toBe(b);
  });

  it("ignores other events, keeping the same state", () => {
    expect(applyCustomised(emptyState, { type: "hub.features", features: [] })).toBe(emptyState);
  });
});

describe("useCustomisation", () => {
  it("loads its own item once, then follows events for it alone", async () => {
    const fetch = vi.fn(async () =>
      Response.json({ ok: true, output: { customisations: [item({ project: "p9" })] } }),
    );
    vi.stubGlobal("fetch", fetch);
    let renders = 0;
    function Dense() {
      renders += 1;
      const c = useCustomisation("p9", "demo", "card");
      return <p>{c === undefined ? "loading" : String(c.document.dense)}</p>;
    }
    render(<Dense />);
    expect(await screen.findByText("false")).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
    const before = renders;
    act(() => {
      customisationStore.dispatch({
        type: "hub.customised",
        customisation: item({ project: "other" }),
      });
      customisationStore.flush();
    });
    expect(renders).toBe(before);
    act(() => {
      customisationStore.dispatch({
        type: "hub.customised",
        customisation: item({ project: "p9", document: { dense: true } }),
      });
      customisationStore.flush();
    });
    expect(screen.getByText("true")).toBeTruthy();
  });
});

describe("loadCustomisations", () => {
  it("never puts back an item an event updated while the load was on its way", async () => {
    let answer: (r: Response) => void = () => {};
    const fetch = vi.fn(() => new Promise<Response>((r) => (answer = r)));
    vi.stubGlobal("fetch", fetch);
    const loading = loadCustomisations("p7");
    // The call goes out once this tab's session is known (ADR 0006).
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    const newer = item({ project: "p7", document: { dense: true }, set: true });
    hear({ type: "hub.customised", customisation: newer });
    const older = item({ project: "p7" });
    const other = item({ project: "p7", name: "page" });
    answer(Response.json({ ok: true, output: { customisations: [older, other] } }));
    await loading;
    const items = customisationStore.getState().items;
    expect(items.get(customisationKey("p7", "demo", "card"))).toBe(newer);
    expect(items.get(customisationKey("p7", "demo", "page"))).toEqual(other);
  });
});

describe("features starting or stopping", () => {
  it("asks again for every item held: what others add to it may have changed (ADR 0004)", async () => {
    const held = item({ project: "p8" });
    hear({ type: "hub.customised", customisation: held });
    const fresh = item({
      project: "p8",
      added: [{ feature: "gh", list: "fields", record: { name: "gh.pr" } }],
    });
    const fetch = vi.fn(async () =>
      Response.json({ ok: true, output: { customisations: [fresh] } }),
    );
    vi.stubGlobal("fetch", fetch);
    hear({ type: "hub.features", features: [] });
    await vi.waitFor(() =>
      expect(
        customisationStore.getState().items.get(customisationKey("p8", "demo", "card")),
      ).toEqual(fresh),
    );
    expect(fetch).toHaveBeenCalled();
  });
});
