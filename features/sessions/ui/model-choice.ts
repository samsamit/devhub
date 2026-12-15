// What the composer says about a session's model and effort: the ones it
// actually runs on. A running session says so itself (sessions.applied); one
// that isn't, or a session about to start, runs on its own choice or else on
// Claude Code's defaults, which sessions.commands reports per project. The
// labels name those, never the word "default". Where Claude Code says
// nothing, the label says who decides instead of guessing.

import type { Catalog, CatalogDefaults, Effort, ModelOption } from "./data.ts";

/** Said where Claude Code picks and hasn't said what: the honest label. */
export const SET_BY_CLAUDE_CODE = "Set by Claude Code";

/** "claude-opus-5-5" → "Opus 5.5"; "claude-fable-5-2[1m]" → "Fable 5.2 (1M)". Other ids as given. */
export function modelName(id: string): string {
  const match = /^claude-([a-z]+)((?:-\d{1,2})+)(?:-\d{8})?(\[1m\])?$/i.exec(id);
  if (!match) return id;
  const [, family, version, long] = match;
  const name = `${family![0]!.toUpperCase()}${family!.slice(1)} ${version!.slice(1).replaceAll("-", ".")}`;
  return long ? `${name} (1M)` : name;
}

export const effortLabel = (e: Effort) =>
  e === "xhigh" ? "Extra high" : e[0]!.toUpperCase() + e.slice(1);

/** A catalog row's name with its version: "Opus 5.5" for the row of `opus`. */
export function rowName(row: ModelOption): string {
  const named = modelName(row.value);
  if (named !== row.value) return named;
  if (row.resolvedModel) {
    const resolved = modelName(row.resolvedModel);
    if (resolved !== row.resolvedModel) return resolved;
  }
  return row.displayName;
}

export type ChoiceLabels = {
  /** The model in use, e.g. "Opus 5.5"; null while the catalog loads. */
  model: string | null;
  /** The effort in use, e.g. "High"; null when the model has none or Claude Code doesn't say. */
  effort: string | null;
  /** One line each for the tooltip, saying where the values come from. */
  detail: string[];
};

const CLAUDE_CODE_ROW = "default";

/** The same model with or without its 1M context suffix. */
const sameModel = (a: string | null, b: string | null) =>
  a !== null && b !== null && a.replace(/\[1m\]$/i, "") === b.replace(/\[1m\]$/i, "");

/**
 * Labels for a session's `model` and `effort` (null: none of its own, so
 * Claude Code's apply), from the project's catalog once it is in, and from
 * what the running session reports (`applied`), which wins where it speaks.
 */
export function choiceLabels(
  choice: { model: string | null; effort: Effort | null },
  catalog: Catalog | undefined,
  applied: CatalogDefaults | null = null,
): ChoiceLabels {
  if (!catalog) {
    return {
      model: choice.model,
      effort: choice.effort && effortLabel(choice.effort),
      detail: [],
    };
  }
  const defaults: CatalogDefaults = catalog.defaults ?? { model: null, effort: null };
  const rowOf = (value: string | null) =>
    value === null ? undefined : catalog.models.find((m) => m.value === value);
  const nameOf = (value: string) => {
    const row = rowOf(value);
    return row ? rowName(row) : modelName(value);
  };
  const resolved = (value: string | null) => rowOf(value)?.resolvedModel ?? value;

  // The model in use, and the canonical id behind it where known.
  const fallbackRow = rowOf(CLAUDE_CODE_ROW);
  const effective =
    applied?.model ?? choice.model ?? defaults.model ?? fallbackRow?.resolvedModel ?? null;
  const model = effective === null ? SET_BY_CLAUDE_CODE : nameOf(effective);
  const ownModel = choice.model !== null;
  // The running session reports another model than set or configured: a /model in its chat.
  const modelSwitched =
    !!applied?.model && !sameModel(applied.model, resolved(choice.model ?? defaults.model));

  // Its effort levels; none listed means the model takes no effort setting.
  const row = rowOf(effective) ?? catalog.models.find((m) => sameModel(m.resolvedModel, effective));
  const supportsEffort = row ? row.efforts.length > 0 : true;
  let effort: string | null = null;
  let effortSource = "";
  if (applied?.model && applied.effort === null && !choice.effort) {
    // The running session sends none: its model takes none, or Claude Code picks.
    effortSource = supportsEffort ? "set by Claude Code for this model" : "";
  } else if (applied?.effort || choice.effort) {
    const inUse = (applied?.effort ?? choice.effort)!;
    effort = effortLabel(inUse);
    effortSource =
      inUse === choice.effort
        ? "set for this session"
        : modelSwitched || (choice.effort === null && inUse !== defaults.effort)
          ? "in use in this session"
          : "from your Claude Code settings";
  } else if (!supportsEffort) {
    effortSource = "";
  } else if (
    defaults.effort &&
    // Claude Code's effort was reported for its own model; another may have its own.
    (!ownModel || sameModel(resolved(choice.model), resolved(defaults.model)))
  ) {
    effort = effortLabel(defaults.effort);
    effortSource = "from your Claude Code settings";
  } else {
    effortSource = "set by Claude Code for this model";
  }

  const modelSource = modelSwitched
    ? " (in use in this session)"
    : ownModel
      ? " (set for this session)"
      : effective === null
        ? ""
        : " (from your Claude Code settings)";
  const detail = [`Model: ${model}${modelSource}`];
  if (effortSource) {
    detail.push(effort ? `Effort: ${effort} (${effortSource})` : `Effort: ${effortSource}`);
  }
  return { model, effort, detail };
}
