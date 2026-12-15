// Core's appearance verbs (docs/specs/appearance.md 7, ADR 0010, D27): one
// appearance for the whole instance, kept as revisions in
// `hub_appearance_revisions` (the last 100), each with who made it. Open to
// agents (write risk at most); an agent's change that makes a text pair fail
// WCAG AA is refused. Every change emits `hub.appearance` with the document,
// which every window resolves and applies itself.

import { z } from "zod";
import type { DatabaseSync } from "../storage.ts";
import { coreTables } from "../tables.ts";
import { defineVerb, VerbFailure, type Verb, type VerbContext } from "../verbs.ts";
import { COLOUR_GROUPS, COLOUR_TOKENS, GROUP_LABELS } from "./catalogue.ts";
import { contrastReport, describePair, newlyFailing, type PairResult } from "./contrast.ts";
import { drivenBy, resolveAppearance, SCALAR_DEFAULTS } from "./derive.ts";
import {
  Appearance,
  AppearancePatch,
  applyPatch,
  BUNDLED_FONTS,
  canonicalAppearance,
  DEFAULT_APPEARANCE,
  SCALAR_NAMES,
} from "./document.ts";
import { PRESETS } from "./presets.ts";

/** How many revisions are kept; undo reaches back this far. */
export const KEPT_REVISIONS = 100;

const By = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("person") }),
    z.object({
      kind: z.literal("agent"),
      session: z.string().nullable().describe("The dev-hub session whose tools made it, if any."),
    }),
  ])
  .describe("Who made the change: the person, or an agent (with its dev-hub session).");
export type By = z.infer<typeof By>;

/** The event every change emits; each window resolves and applies the document. */
export type AppearanceEvent = {
  type: "hub.appearance";
  revision: number;
  appearance: Appearance;
  by: By | null;
  at: string | null;
};

type Row = { revision: number; document: string; by: string; at: string };

function rows(db: DatabaseSync, limit = KEPT_REVISIONS): Row[] {
  return coreTables(db)
    .prepare(
      "SELECT revision, document, by, at FROM hub_appearance_revisions ORDER BY revision DESC LIMIT ?",
    )
    .all(limit) as Row[];
}

/** A stored document as it reads now; one that no longer fits reads as the default. */
function read(document: string): Appearance {
  const parsed = Appearance.safeParse(JSON.parse(document));
  return parsed.success ? parsed.data : DEFAULT_APPEARANCE;
}

type Current = { revision: number; appearance: Appearance; by: By | null; at: string | null };

export function currentAppearance(db: DatabaseSync): Current {
  const [row] = rows(db, 1);
  if (!row) return { revision: 0, appearance: DEFAULT_APPEARANCE, by: null, at: null };
  return {
    revision: row.revision,
    appearance: read(row.document),
    by: JSON.parse(row.by) as By,
    at: row.at,
  };
}

function revisionAt(db: DatabaseSync, revision: number): Appearance | null {
  if (revision === 0) return DEFAULT_APPEARANCE;
  const row = coreTables(db)
    .prepare("SELECT document FROM hub_appearance_revisions WHERE revision = ?")
    .get(revision) as { document: string } | undefined;
  return row ? read(row.document) : null;
}

const byOf = (ctx: VerbContext): By =>
  ctx.caller === "agent" ? { kind: "agent", session: ctx.session ?? null } : { kind: "person" };

const same = (a: Appearance, b: Appearance) =>
  JSON.stringify(sortedDeep(a)) === JSON.stringify(sortedDeep(b));

const failing = (report: PairResult[]) => report.filter((p) => !p.passes);

/** The latest revision the person made, or the default when they made none. */
function lastByPerson(db: DatabaseSync): Appearance {
  const row = coreTables(db)
    .prepare(
      "SELECT document FROM hub_appearance_revisions WHERE json_extract(by, '$.kind') = 'person' ORDER BY revision DESC LIMIT 1",
    )
    .get() as { document: string } | undefined;
  return row ? read(row.document) : DEFAULT_APPEARANCE;
}

/**
 * Per pair, the lower of its contrast on the default and on the person's
 * latest revision: what an agent's change may not go below.
 */
function contrastFloor(db: DatabaseSync): PairResult[] {
  const person = new Map(
    contrastReport(resolveAppearance(lastByPerson(db))).map((p) => [
      `${p.mode}:${p.fg}:${p.bg}`,
      p,
    ]),
  );
  return contrastReport(resolveAppearance(DEFAULT_APPEARANCE)).map((p) => {
    const q = person.get(`${p.mode}:${p.fg}:${p.bg}`);
    return q && q.ratio < p.ratio ? q : p;
  });
}

/** Saves `next` as a new revision (unless it changes nothing), guarding an agent's change. */
function save(ctx: VerbContext, next: Appearance, now: Current) {
  const doc = canonicalAppearance(next);
  const after = contrastReport(resolveAppearance(doc));
  if (same(doc, now.appearance)) {
    return {
      revision: now.revision,
      appearance: now.appearance,
      changed: false,
      failing: failing(after),
    };
  }
  if (ctx.caller === "agent") {
    // Measured against a floor the person accepted, never the revision in
    // force: else an agent could lower a failing pair a step at a time.
    const worse = newlyFailing(contrastFloor(ctx.db), after);
    if (worse.length > 0) {
      throw new VerbFailure(
        "Refused: this change makes text hard to read (WCAG AA): " +
          worse.map(describePair).join("; ") +
          ". Pick colours with more contrast, or ask the person to set it in Settings → Appearance.",
      );
    }
  }
  const by = byOf(ctx);
  const at = new Date().toISOString();
  const db = coreTables(ctx.db);
  const revision = now.revision + 1;
  db.prepare(
    "INSERT INTO hub_appearance_revisions (revision, document, by, at) VALUES (?, ?, ?, ?)",
  ).run(revision, JSON.stringify(doc), JSON.stringify(by), at);
  db.prepare("DELETE FROM hub_appearance_revisions WHERE revision <= ?").run(
    revision - KEPT_REVISIONS,
  );
  const event: AppearanceEvent = { type: "hub.appearance", revision, appearance: doc, by, at };
  ctx.emit(event);
  return { revision, appearance: doc, changed: true, failing: failing(after) };
}

/** Key order doesn't count as a change. */
function sortedDeep(doc: unknown): unknown {
  const sort = (v: unknown): unknown =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
        )
      : v;
  return sort(doc);
}

const PairOut = z.object({
  mode: z.enum(["light", "dark"]),
  fg: z.string().describe("The text (or ring) token."),
  bg: z.string().describe("The surface it sits on."),
  ratio: z.number().describe("Its contrast ratio, to two places."),
  min: z.number().describe("What WCAG AA asks: 4.5 for text, 3 for the focus ring."),
  passes: z.boolean(),
});

const Changed = z.object({
  revision: z
    .number()
    .int()
    .describe("The revision now in force (unchanged when nothing changed)."),
  appearance: Appearance,
  changed: z.boolean().describe("false: the change set nothing new, so no revision was made."),
  failing: z
    .array(PairOut)
    .describe("The pairs below AA now, in both modes; some of the defaults fail already."),
});

const ResolvedMode = z.object({
  values: z
    .record(z.string(), z.string().nullable())
    .describe("Every colour token's value as oklch; null where the browser's own applies."),
  origin: z
    .record(z.string(), z.enum(["default", "preset", "set", "derived"]))
    .describe(
      "Where each value comes from: default (theme.css), preset, set (pinned), derived (auto).",
    ),
});

export const appearanceVerb = defineVerb({
  name: "hub.appearance",
  scope: "free",
  risk: "read",
  description:
    "dev-hub's appearance (one for the whole instance): the document (preset, mode, the colours " +
    "set per mode, and scalars such as radius, fonts, text size, density, shadow), every token's " +
    "resolved value with where it comes from, the pairs below WCAG AA, and the catalogue: every " +
    "token with its group, level, whether it is a seed and what it drives, the scalars with " +
    "their defaults, the presets and the bundled fonts. Read it before hub.setAppearance.",
  input: z.object({}),
  output: z.object({
    revision: z.number().int().describe("0 until anything was set."),
    at: z.string().nullable(),
    by: By.nullable(),
    appearance: Appearance,
    resolved: z.object({
      light: ResolvedMode,
      dark: ResolvedMode,
      scalars: z.record(z.string(), z.unknown()).describe("Every scalar's value in force."),
    }),
    failing: z.array(PairOut),
    catalogue: z.object({
      colours: z.array(
        z.object({
          name: z.string(),
          label: z.string(),
          group: z.enum(COLOUR_GROUPS),
          groupLabel: z.string(),
          level: z.enum(["basic", "advanced"]),
          seed: z.boolean(),
          drives: z.array(z.string()).describe("Tokens derived from it while they aren't set."),
        }),
      ),
      scalars: z.record(z.string(), z.unknown()).describe("Each scalar's default."),
      presets: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          description: z.string(),
          light: z.record(z.string(), z.string()),
          dark: z.record(z.string(), z.string()),
        }),
      ),
      bundledFonts: z.array(z.object({ id: z.string(), label: z.string(), kind: z.string() })),
    }),
  }),
  run: async (_input, ctx) => {
    const now = currentAppearance(ctx.db);
    const resolved = resolveAppearance(now.appearance);
    return {
      ...now,
      resolved: { light: resolved.light, dark: resolved.dark, scalars: resolved.scalars },
      failing: failing(contrastReport(resolved)),
      catalogue: {
        colours: COLOUR_TOKENS.map((t) => ({
          ...t,
          groupLabel: GROUP_LABELS[t.group],
          drives: drivenBy(t.name),
        })),
        scalars: { ...SCALAR_DEFAULTS },
        presets: PRESETS.map((p) => ({ ...p })),
        bundledFonts: BUNDLED_FONTS.map((f) => ({ ...f })),
      },
    };
  },
});

export const setAppearanceVerb = defineVerb({
  name: "hub.setAppearance",
  scope: "free",
  risk: "write",
  description:
    "Changes dev-hub's appearance for everyone, at once, in every open window. Give the fields " +
    "to change (the rest stay): mode; light and dark colours by token (any CSS colour form, " +
    "stored as oklch; null unpins one, so it is derived again); a preset to start over from " +
    "(clears the colours set before); or a scalar (null puts its default back). `replace` sets " +
    "a whole document instead (an import). Set seeds (primary, background, foreground, sidebar, " +
    "the status tones) and let the rest be derived. An agent's change is refused when it makes " +
    "a text pair fail WCAG AA. The user sees it with an Undo; hub.undoAppearance reverts it. " +
    "Emits hub.appearance. Returns the revision in force.",
  input: AppearancePatch.extend({
    replace: Appearance.optional().describe(
      "A whole appearance document to set instead of fields (as hub.appearance gives it).",
    ),
    revision: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("The revision you read; refused when the appearance changed since."),
  }).strict(),
  output: Changed,
  run: async ({ replace, revision, ...patch }, ctx) => {
    const now = currentAppearance(ctx.db);
    if (revision !== undefined && revision !== now.revision) {
      throw new VerbFailure(
        `the appearance changed since revision ${revision} (now ${now.revision}); read it again`,
      );
    }
    if (replace && Object.keys(patch).length > 0) {
      throw new VerbFailure("give either replace or fields to change, not both");
    }
    return save(ctx, replace ?? applyPatch(now.appearance, patch), now);
  },
});

export const undoAppearanceVerb = defineVerb({
  name: "hub.undoAppearance",
  scope: "free",
  risk: "write",
  description:
    "Puts an earlier appearance back, as a new revision: without `revision`, the one before the " +
    "latest change (so a second undo redoes the first); with it, that revision (0 is the " +
    "default). Give `current` to undo only if nothing changed since. Use it to undo an agent's or your " +
    `own change. The last ${KEPT_REVISIONS} revisions are kept. Emits hub.appearance.`,
  input: z.object({
    revision: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("The revision to go back to (hub.appearanceHistory lists them)."),
    current: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "The revision you expect in force (the change you undo); refused when another came since.",
      ),
  }),
  output: Changed,
  run: async ({ revision, current }, ctx) => {
    const now = currentAppearance(ctx.db);
    if (current !== undefined && current !== now.revision) {
      throw new VerbFailure(
        `the appearance changed since revision ${current} (now ${now.revision}); nothing was undone`,
      );
    }
    if (now.revision === 0)
      throw new VerbFailure("nothing to undo: the appearance was never changed");
    const target = revision ?? now.revision - 1;
    if (target >= now.revision) {
      throw new VerbFailure(
        `revision ${target} is not earlier than the one in force (${now.revision})`,
      );
    }
    const doc = revisionAt(ctx.db, target);
    if (!doc) throw new VerbFailure(`revision ${target} is no longer kept`);
    return save(ctx, doc, now);
  },
});

/** The fields that differ between two documents, as hub.appearanceHistory names them. */
function changedFields(before: Appearance, after: Appearance): string[] {
  const out: string[] = [];
  if (before.preset !== after.preset) out.push("preset");
  if (before.mode !== after.mode) out.push("mode");
  for (const mode of ["light", "dark"] as const) {
    const names = new Set([...Object.keys(before[mode]), ...Object.keys(after[mode])]);
    for (const n of names) if (before[mode][n] !== after[mode][n]) out.push(`${mode}.${n}`);
  }
  for (const s of SCALAR_NAMES) {
    if (JSON.stringify(before[s]) !== JSON.stringify(after[s])) out.push(s);
  }
  return out;
}

export const appearanceHistoryVerb = defineVerb({
  name: "hub.appearanceHistory",
  scope: "free",
  risk: "read",
  description:
    "The appearance's recent revisions, the latest first: each with who made it (the person or " +
    "an agent and its session), when, and which fields it changed. hub.undoAppearance goes back " +
    "to one.",
  input: z.object({
    limit: z.number().int().min(1).max(KEPT_REVISIONS).default(20).describe("How many, at most."),
  }),
  output: z.object({
    revisions: z.array(
      z.object({
        revision: z.number().int(),
        at: z.string(),
        by: By,
        changed: z
          .array(z.string())
          .nullable()
          .describe(
            "Fields changed, e.g. mode, light.primary, radius; null when the one before is no longer kept.",
          ),
      }),
    ),
  }),
  run: async ({ limit }, ctx) => {
    const list = rows(ctx.db, limit + 1);
    return {
      revisions: list.slice(0, limit).map((row, i) => {
        const previous = list[i + 1];
        const before = previous ? read(previous.document) : revisionAt(ctx.db, row.revision - 1);
        return {
          revision: row.revision,
          at: row.at,
          by: JSON.parse(row.by) as By,
          changed: before ? changedFields(before, read(row.document)) : null,
        };
      }),
    };
  },
});

export const appearanceVerbs = (): Verb[] => [
  appearanceVerb,
  setAppearanceVerb,
  undoAppearanceVerb,
  appearanceHistoryVerb,
];
