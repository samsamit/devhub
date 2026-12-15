// The appearance verbs at the verb seam (docs/specs/appearance.md 7).

import { describe, expect, it } from "vite-plus/test";
import type { HubEvent } from "../events.ts";
import { openDatabase } from "../storage.ts";
import { VerbFailure, agentRefusal, type Caller, type VerbContext } from "../verbs.ts";
import { NEUTRAL } from "./catalogue.ts";
import {
  appearanceHistoryVerb,
  appearanceVerb,
  KEPT_REVISIONS,
  setAppearanceVerb,
  undoAppearanceVerb,
  type AppearanceEvent,
} from "./verbs.ts";

function hub() {
  const db = openDatabase(":memory:");
  const events: HubEvent[] = [];
  const ctx = (caller: Caller = "user", session?: string): VerbContext => ({
    caller,
    ...(session ? { session } : {}),
    db,
    emit: (e) => events.push(e),
  });
  const set = (input: unknown, c = ctx()) =>
    setAppearanceVerb.run(setAppearanceVerb.input.parse(input), c);
  const undo = (input: unknown = {}, c = ctx()) =>
    undoAppearanceVerb.run(undoAppearanceVerb.input.parse(input), c);
  const get = () => appearanceVerb.run({}, ctx());
  const history = (limit = 20) => appearanceHistoryVerb.run({ limit }, ctx());
  return { db, events, ctx, set, undo, get, history };
}

describe("hub.appearance", () => {
  it("answers the default with the catalogue, before anything was set", async () => {
    const { get } = hub();
    const out = await get();
    expect(out.revision).toBe(0);
    expect(out.appearance).toEqual({ preset: "neutral", mode: "system", light: {}, dark: {} });
    expect(out.resolved.light.values).toEqual(NEUTRAL.light);
    const primary = out.catalogue.colours.find((c) => c.name === "primary")!;
    expect(primary).toMatchObject({ seed: true, level: "basic", group: "accent" });
    expect(primary.drives).toContain("primary-foreground");
    expect(out.catalogue.presets.map((p) => p.id)).toContain("high-contrast");
    expect(appearanceVerb.output.safeParse(out).success).toBe(true);
  });
});

describe("hub.setAppearance", () => {
  it("sets fields, stores colours as oklch, and tells every window", async () => {
    const { set, get, events } = hub();
    const out = await set({ mode: "dark", light: { primary: "#2563eb" }, radius: 0.25 });
    expect(out).toMatchObject({ revision: 1, changed: true });
    expect(out.appearance.light.primary).toBe("oklch(0.5461 0.2152 262.881)");
    expect((await get()).appearance).toMatchObject({ mode: "dark", radius: 0.25 });
    const event = events.at(-1) as AppearanceEvent;
    expect(event).toMatchObject({ type: "hub.appearance", revision: 1, by: { kind: "person" } });
    expect(event.appearance.light.primary).toBe(out.appearance.light.primary);
  });

  it("unpins a colour and puts a scalar's default back with null", async () => {
    const { set } = hub();
    await set({ light: { primary: "#2563eb", ring: "#000" }, radius: 1 });
    const out = await set({ light: { ring: null }, radius: null });
    expect(out.appearance.light).toEqual({ primary: "oklch(0.5461 0.2152 262.881)" });
    expect(out.appearance).not.toHaveProperty("radius");
  });

  it("starts over from a preset, keeping mode and scalars", async () => {
    const { set } = hub();
    await set({
      mode: "light",
      light: { primary: "#2563eb" },
      dark: { background: "#000" },
      radius: 1,
    });
    const out = await set({ preset: "green" });
    expect(out.appearance).toMatchObject({
      preset: "green",
      mode: "light",
      radius: 1,
      light: {},
      dark: {},
    });
  });

  it("makes no revision for a change that sets nothing new", async () => {
    const { set, events } = hub();
    await set({ mode: "dark" });
    const out = await set({ mode: "dark" });
    expect(out).toMatchObject({ revision: 1, changed: false });
    expect(events).toHaveLength(1);
  });

  it("refuses unknown tokens, bad colours and CSS text", () => {
    for (const input of [
      { light: { "not-a-token": "#fff" } },
      { light: { primary: "red; } body { display: none" } },
      { light: { primary: "url(https://example.com/x)" } },
      { light: { primary: "var(--ring)" } },
      { radius: 9 },
      { textSize: 12 },
      { fontSans: { kind: "installed", family: 'Menlo"; } *{' } },
      { fontSans: { kind: "bundled", id: "comic-sans" } },
      { selector: "body" },
    ]) {
      expect(setAppearanceVerb.input.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
  });

  it("imports a whole document with replace, and refuses replace with fields", async () => {
    const { set } = hub();
    const out = await set({
      replace: {
        preset: "warm",
        mode: "light",
        light: { primary: "#c2410c" },
        dark: {},
        density: "compact",
      },
    });
    expect(out.appearance).toMatchObject({ preset: "warm", density: "compact" });
    expect(out.appearance.light.primary).toMatch(/^oklch\(/);
    await expect(
      set({ replace: { preset: "neutral", mode: "system", light: {}, dark: {} }, mode: "dark" }),
    ).rejects.toThrow(VerbFailure);
  });

  it("refuses a change made against an older revision", async () => {
    const { set } = hub();
    await set({ mode: "dark" });
    await expect(set({ mode: "light", revision: 0 })).rejects.toThrow(/changed since/);
    await expect(set({ mode: "light", revision: 1 })).resolves.toMatchObject({ revision: 2 });
  });

  it("refuses an agent's change that makes text hard to read, naming the pairs", async () => {
    const { set, ctx, get } = hub();
    const agent = ctx("agent", "s-1");
    await expect(set({ light: { "muted-foreground": "oklch(0.85 0 0)" } }, agent)).rejects.toThrow(
      /light: muted-foreground on background .*needs 4\.5/,
    );
    expect((await get()).revision).toBe(0);
    // The person may save it, with the pairs reported.
    const out = await set({ light: { "muted-foreground": "oklch(0.85 0 0)" } });
    expect(out.failing.map((p) => `${p.mode} ${p.fg} ${p.bg}`)).toContain(
      "light muted-foreground background",
    );
  });

  it("lets an agent make a readable change, attributed to its session", async () => {
    const { set, ctx, events } = hub();
    const out = await set({ preset: "blue", mode: "dark" }, ctx("agent", "s-1"));
    expect(out.changed).toBe(true);
    expect((events.at(-1) as AppearanceEvent).by).toEqual({ kind: "agent", session: "s-1" });
  });
});

describe("hub.undoAppearance", () => {
  it("puts the revision before the last change back, as a new revision", async () => {
    const { set, undo, ctx } = hub();
    await set({ mode: "dark" });
    await set({ preset: "violet" }, ctx("agent"));
    const out = await undo();
    expect(out).toMatchObject({ revision: 3, changed: true });
    expect(out.appearance).toMatchObject({ preset: "neutral", mode: "dark" });
  });

  it("goes back to a named revision, 0 being the default", async () => {
    const { set, undo } = hub();
    await set({ mode: "dark" });
    await set({ radius: 1 });
    expect((await undo({ revision: 0 })).appearance).toEqual({
      preset: "neutral",
      mode: "system",
      light: {},
      dark: {},
    });
  });

  it("says when there is nothing to undo or the revision is gone", async () => {
    const { set, undo, db } = hub();
    await expect(undo()).rejects.toThrow(/nothing to undo/);
    for (let i = 0; i < KEPT_REVISIONS + 2; i++) await set({ radius: (i % 10) / 10 });
    const count = db.prepare("SELECT count(*) AS n FROM hub_appearance_revisions").get() as {
      n: number;
    };
    expect(count.n).toBe(KEPT_REVISIONS);
    await expect(undo({ revision: 1 })).rejects.toThrow(/no longer kept/);
    await expect(undo({ revision: 500 })).rejects.toThrow(/not earlier/);
  });
});

describe("hub.appearanceHistory", () => {
  it("lists revisions, the latest first, with who and what changed", async () => {
    const { set, history, ctx } = hub();
    await set({ mode: "dark" });
    await set({ light: { primary: "#2563eb" }, radius: 0.5 }, ctx("agent", "s-9"));
    const { revisions } = await history();
    expect(revisions.map((r) => r.revision)).toEqual([2, 1]);
    expect(revisions[0]).toMatchObject({
      by: { kind: "agent", session: "s-9" },
      changed: ["light.primary", "radius"],
    });
    expect(revisions[1]!.changed).toEqual(["mode"]);
  });
});

describe("who may call them", () => {
  it("leaves every appearance verb open to agents, none above write", () => {
    for (const verb of [
      appearanceVerb,
      setAppearanceVerb,
      undoAppearanceVerb,
      appearanceHistoryVerb,
    ]) {
      expect(agentRefusal(verb), verb.name).toBeUndefined();
      expect(verb.risk).not.toBe("approve");
      expect(verb.scope).toBe("free");
    }
  });
});

describe("the agent guard (review)", () => {
  it("can't be worn down a step at a time below what the person accepted", async () => {
    const { set, ctx } = hub();
    await set({ light: { "muted-foreground": "oklch(0.7 0 0)" } });
    const agent = ctx("agent");
    let refused = false;
    for (let l = 0.72; l <= 0.95 && !refused; l += 0.02) {
      try {
        await set({ light: { "muted-foreground": `oklch(${l.toFixed(2)} 0 0)` } }, agent);
      } catch {
        refused = true;
      }
    }
    expect(refused).toBe(true);
  });

  it("guards an agent's undo and replace as any change", async () => {
    const { set, undo, ctx } = hub();
    await set({ light: { "muted-foreground": "oklch(0.9 0 0)" } });
    await set({ light: { "muted-foreground": null } });
    await expect(undo({}, ctx("agent"))).rejects.toThrow(/hard to read/);
    await expect(
      set(
        {
          replace: {
            preset: "neutral",
            mode: "system",
            light: { foreground: "oklch(0.95 0 0)" },
            dark: {},
          },
        },
        ctx("agent"),
      ),
    ).rejects.toThrow(/hard to read/);
  });

  it("measures a selection colour against the text until its own is set", async () => {
    const { set, ctx } = hub();
    await expect(set({ light: { selection: "oklch(0.145 0 0)" } }, ctx("agent"))).rejects.toThrow(
      /selection-foreground on selection/,
    );
  });
});

describe("undo and history (review)", () => {
  it("undoes only when nothing changed since the change it names", async () => {
    const { set, undo } = hub();
    await set({ mode: "dark" });
    await set({ radius: 1 });
    await expect(undo({ current: 1 })).rejects.toThrow(/changed since/);
    await expect(undo({ current: 2 })).resolves.toMatchObject({ revision: 3 });
  });

  it("says what changed is unknown once the revision before is gone", async () => {
    const { set, history } = hub();
    for (let i = 0; i < KEPT_REVISIONS + 1; i++) await set({ radius: (i % 10) / 10 + 0.05 });
    const { revisions } = await history(KEPT_REVISIONS);
    expect(revisions.at(-1)!.changed).toBeNull();
    expect(revisions[0]!.changed).toEqual(["radius"]);
  });
});
