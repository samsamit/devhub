import { DEFAULT_APPEARANCE } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import {
  draftOf,
  edit,
  isDirty,
  pickPreset,
  redo,
  setColour,
  setField,
  undo,
  withColourInBoth,
} from "./draft.ts";

const saved = { ...DEFAULT_APPEARANCE };

describe("the appearance draft", () => {
  it("starts as the saved document and isn't dirty", () => {
    const d = draftOf(saved);
    expect(d.doc).toEqual(saved);
    expect(isDirty(d, saved)).toBe(false);
  });

  it("sets a colour as oklch, and null unpins it", () => {
    let d = edit(draftOf(saved), (doc) => setColour(doc, "light", "primary", "#2563eb"));
    expect(d.doc.light.primary).toBe("oklch(0.5461 0.2152 262.881)");
    expect(isDirty(d, saved)).toBe(true);
    d = edit(d, (doc) => setColour(doc, "light", "primary", null));
    expect(d.doc.light).toEqual({});
    expect(isDirty(d, saved)).toBe(false);
  });

  it("ignores a colour it can't read", () => {
    const d = edit(draftOf(saved), (doc) => setColour(doc, "light", "primary", "nope"));
    expect(d.doc).toEqual(saved);
    expect(d.past).toHaveLength(0);
  });

  it("sets a field, and its default clears it", () => {
    let d = edit(draftOf(saved), (doc) => setField(doc, "radius", 0.25));
    expect(d.doc.radius).toBe(0.25);
    d = edit(d, (doc) => setField(doc, "radius", undefined));
    expect(d.doc).not.toHaveProperty("radius");
  });

  it("picks a preset, clearing the colours set and keeping the rest", () => {
    let d = edit(draftOf(saved), (doc) => setColour(doc, "dark", "background", "#000"));
    d = edit(d, (doc) => setField(doc, "mode", "dark"));
    d = edit(d, (doc) => pickPreset(doc, "green"));
    expect(d.doc).toMatchObject({ preset: "green", mode: "dark", light: {}, dark: {} });
  });

  it("sets an accent in both modes at once", () => {
    const d = edit(draftOf(saved), (doc) => withColourInBoth(doc, "primary", "#2563eb", "#3b82f6"));
    expect(d.doc.light.primary).toMatch(/^oklch/);
    expect(d.doc.dark.primary).toMatch(/^oklch/);
  });

  it("undoes and redoes edits, and a new edit drops the redo", () => {
    let d = edit(draftOf(saved), (doc) => setField(doc, "radius", 0.25));
    d = edit(d, (doc) => setField(doc, "density", "compact"));
    d = undo(d);
    expect(d.doc).toMatchObject({ radius: 0.25 });
    expect(d.doc).not.toHaveProperty("density");
    d = redo(d);
    expect(d.doc.density).toBe("compact");
    d = undo(undo(d));
    expect(d.doc).toEqual(saved);
    expect(undo(d)).toBe(d);
    d = edit(d, (doc) => setField(doc, "shadow", "none"));
    expect(redo(d)).toBe(d);
  });

  it("makes one undo step of a run of edits under one key (a drag)", () => {
    let d = draftOf(saved);
    for (const r of [0.1, 0.2, 0.3]) d = edit(d, (doc) => setField(doc, "radius", r), "radius");
    expect(d.past).toHaveLength(1);
    d = edit(d, (doc) => setField(doc, "density", "compact"), "density");
    d = edit(d, (doc) => setField(doc, "radius", 0.4), "radius");
    expect(d.past).toHaveLength(3);
    expect(undo(d).doc.radius).toBe(0.3);
  });
});
