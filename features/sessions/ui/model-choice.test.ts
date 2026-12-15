import { describe, expect, it } from "vite-plus/test";
import type { Catalog } from "./data.ts";
import { choiceLabels, modelName, rowName, SET_BY_CLAUDE_CODE } from "./model-choice.ts";

const all = ["low", "medium", "high", "xhigh", "max"] as const;
const catalog: Catalog = {
  commands: [],
  models: [
    {
      value: "default",
      resolvedModel: "claude-opus-5-5",
      displayName: "Default (recommended)",
      description: "Opus 5.5 · Best for everyday, complex tasks",
      efforts: [...all],
    },
    {
      value: "opus",
      resolvedModel: "claude-opus-5-5",
      displayName: "Opus",
      description: "Opus 5.5",
      efforts: [...all],
    },
    {
      value: "claude-fable-5-2[1m]",
      resolvedModel: "claude-fable-5-2",
      displayName: "Fable",
      description: "Fable 5.2",
      efforts: [...all],
    },
    {
      value: "sonnet",
      resolvedModel: "claude-sonnet-5-5",
      displayName: "Sonnet",
      description: "Sonnet 5.5",
      efforts: [...all],
    },
    { value: "haiku", resolvedModel: null, displayName: "Haiku", description: "", efforts: [] },
  ],
  defaults: { model: "claude-opus-5-5", effort: "medium" },
};

describe("modelName", () => {
  it("names canonical ids with their version", () => {
    expect(modelName("claude-opus-5-5")).toBe("Opus 5.5");
    expect(modelName("claude-fable-5-2[1m]")).toBe("Fable 5.2 (1M)");
    expect(modelName("claude-haiku-4-5-20251001")).toBe("Haiku 4.5");
  });

  it("leaves aliases and other ids as they are", () => {
    expect(modelName("opus")).toBe("opus");
    expect(modelName("gpt-x")).toBe("gpt-x");
  });

  it("names a catalog row by the model behind its alias", () => {
    expect(rowName(catalog.models[1]!)).toBe("Opus 5.5");
    expect(rowName(catalog.models[2]!)).toBe("Fable 5.2 (1M)");
    expect(rowName(catalog.models[4]!)).toBe("Haiku");
  });
});

describe("choiceLabels", () => {
  it("names Claude Code's model and effort for a session that sets neither", () => {
    const labels = choiceLabels({ model: null, effort: null }, catalog);
    expect(labels).toMatchObject({ model: "Opus 5.5", effort: "Medium" });
    expect(labels.detail).toEqual([
      "Model: Opus 5.5 (from your Claude Code settings)",
      "Effort: Medium (from your Claude Code settings)",
    ]);
    expect(JSON.stringify(labels).toLowerCase()).not.toContain("default");
  });

  it("names the session's own model and effort", () => {
    const labels = choiceLabels({ model: "sonnet", effort: "xhigh" }, catalog);
    expect(labels).toMatchObject({ model: "Sonnet 5.5", effort: "Extra high" });
    expect(labels.detail[0]).toBe("Model: Sonnet 5.5 (set for this session)");
  });

  it("keeps Claude Code's effort for its own model picked by alias", () => {
    expect(choiceLabels({ model: "opus", effort: null }, catalog).effort).toBe("Medium");
  });

  it("doesn't guess the effort Claude Code gives another model", () => {
    const labels = choiceLabels({ model: "sonnet", effort: null }, catalog);
    expect(labels.effort).toBeNull();
    expect(labels.detail[1]).toBe("Effort: set by Claude Code for this model");
  });

  it("shows no effort for a model without one", () => {
    const labels = choiceLabels({ model: "haiku", effort: null }, catalog);
    expect(labels).toMatchObject({ model: "Haiku", effort: null });
    expect(labels.detail).toHaveLength(1);
  });

  it("falls back to the catalog's own row when Claude Code reports no defaults", () => {
    const labels = choiceLabels(
      { model: null, effort: null },
      { ...catalog, defaults: { model: null, effort: null } },
    );
    expect(labels.model).toBe("Opus 5.5");
    expect(labels.effort).toBeNull();
  });

  it("says Claude Code decides when nothing names the model", () => {
    const labels = choiceLabels(
      { model: null, effort: null },
      { commands: [], models: [], defaults: { model: null, effort: null } },
    );
    expect(labels.model).toBe(SET_BY_CLAUDE_CODE);
  });

  it("shows an unlisted model by its id", () => {
    expect(choiceLabels({ model: "claude-opus-4-7", effort: null }, catalog).model).toBe(
      "Opus 4.7",
    );
  });

  it("knows nothing of Claude Code's choice before the catalog is in", () => {
    expect(choiceLabels({ model: null, effort: null }, undefined)).toEqual({
      model: null,
      effort: null,
      detail: [],
    });
  });
});

describe("choiceLabels for a running session", () => {
  it("names what the session reports it runs on", () => {
    const labels = choiceLabels({ model: null, effort: null }, catalog, {
      model: "claude-opus-5-5",
      effort: "medium",
    });
    expect(labels.detail).toEqual([
      "Model: Opus 5.5 (from your Claude Code settings)",
      "Effort: Medium (from your Claude Code settings)",
    ]);
  });

  it("knows the effort Claude Code gives a model of the session's own", () => {
    const labels = choiceLabels({ model: "sonnet", effort: null }, catalog, {
      model: "claude-sonnet-5-5",
      effort: "high",
    });
    expect(labels).toMatchObject({ model: "Sonnet 5.5", effort: "High" });
    expect(labels.detail[0]).toBe("Model: Sonnet 5.5 (set for this session)");
  });

  it("shows a model switched in the chat (/model) as in use", () => {
    const labels = choiceLabels({ model: null, effort: null }, catalog, {
      model: "claude-fable-5-2[1m]",
      effort: "low",
    });
    expect(labels).toMatchObject({ model: "Fable 5.2 (1M)", effort: "Low" });
    expect(labels.detail).toEqual([
      "Model: Fable 5.2 (1M) (in use in this session)",
      "Effort: Low (in use in this session)",
    ]);
  });

  it("shows no effort where the running session sends none", () => {
    const labels = choiceLabels({ model: null, effort: null }, catalog, {
      model: "claude-opus-5-5",
      effort: null,
    });
    expect(labels.effort).toBeNull();
    expect(labels.detail[1]).toBe("Effort: set by Claude Code for this model");
  });

  it("matches a 1M model to its row", () => {
    const labels = choiceLabels({ model: "claude-fable-5-2[1m]", effort: null }, catalog, {
      model: "claude-fable-5-2[1m]",
      effort: "max",
    });
    expect(labels).toMatchObject({ model: "Fable 5.2 (1M)", effort: "Max" });
    expect(labels.detail[0]).toBe("Model: Fable 5.2 (1M) (set for this session)");
  });
});
