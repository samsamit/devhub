// Core's store and verbs for customisations (P8, `customisation.ts`): one
// document per feature, name and project in `hub_customisations`, reached
// only through `hub.customisations` and `hub.customise`.
// Only running features' customisations are offered; a stopped feature's
// documents stay stored and come back when it starts again. Nothing is
// migrated in the table: a registration's `upgrade` names a field's old
// values and what each reads as now, applied as a stored document is read;
// one that still doesn't fit its schema is set aside for the default (with the
// reason), one that names something gone stays in force with those names
// marked stale.

import { z } from "zod";
import {
  addedRecords,
  checkDocument,
  defaultWith,
  withAdded,
  withContributedParts,
  offered,
  fromRecordsIn,
  MAX_DOCUMENT_BYTES,
  readsFrom,
  sourceKey,
  upgraded,
  type Contribution,
  type Customisation,
  type CustomisationItem,
} from "./customisation.ts";
import type { Feature } from "./feature.ts";
import type { DatabaseSync } from "./storage.ts";
import { coreTables as storage } from "./tables.ts";
import { defineVerb, VerbFailure, type Verb } from "./verbs.ts";

/** The event `hub.customise` publishes, once for the document written and once for each customisation reading records from it. */
export type CustomisedEvent = { type: "hub.customised"; customisation: CustomisationItem };

const MAX_BYTES = MAX_DOCUMENT_BYTES;

type Found = { feature: Feature; customisation: Customisation };

function find(running: readonly Feature[], feature: string, name: string): Found {
  const f = running.find((x) => x.name === feature);
  const c = f?.customisations?.find((x) => x.name === name);
  if (!f || !c) {
    throw new VerbFailure(
      `no running feature "${feature}" registers a customisation "${name}"; ` +
        "hub.customisations lists those in force",
    );
  }
  return { feature: f, customisation: c };
}

function stored(db: DatabaseSync, feature: string, name: string, project: string): unknown {
  const row = storage(db)
    .prepare(
      "SELECT document FROM hub_customisations WHERE feature = ? AND name = ? AND project = ?",
    )
    .get(feature, name, project) as { document: string } | undefined;
  return row ? (JSON.parse(row.document) as unknown) : undefined;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The customisations `c` reads records from, as `sourceKey` names them. */
function sourcesFound(running: readonly Feature[], { feature, customisation: c }: Found) {
  const found = new Map<string, Found>();
  for (const from of fromRecordsIn(c)) {
    const owner = running.find((f) => f.name === (from.feature ?? feature.name));
    const source = owner?.customisations?.find((x) => x.name === from.customisation);
    if (owner && source) found.set(sourceKey(from), { feature: owner, customisation: source });
  }
  return found;
}

/** What the other running features contribute to `found` (ADR 0004), in running order. */
function contributionsTo(running: readonly Feature[], { feature, customisation: c }: Found) {
  return running.flatMap((f) =>
    f.name === feature.name
      ? []
      : (f.contributes ?? [])
          .filter((x) => x.feature === feature.name && x.customisation === c.name)
          .map((contribution: Contribution) => ({ feature: f.name, contribution })),
  );
}

/** One customisation in one project: the document in force and what it offers. */
function item(
  db: DatabaseSync,
  running: readonly Feature[],
  found: Found,
  project: string,
): CustomisationItem {
  const { feature, customisation: c } = found;
  // The sources read nothing from records (checked at registration), so this doesn't recurse.
  // A source's names include what running features add to it.
  const docs = Object.fromEntries(
    [...sourcesFound(running, found)].map(([key, source]) => {
      const read = item(db, running, source, project);
      return [key, withAdded(read.document, read.added ?? [])];
    }),
  );
  const contributions = contributionsTo(running, found);
  const names = withContributedParts(offered(c, docs, project), contributions);
  const fallback = defaultWith(
    c,
    contributions.map((x) => x.contribution),
    names,
  );
  const { document: saved, problem } = upgraded(c, stored(db, feature.name, c.name, project), docs);
  let document = fallback;
  let setAside: string | null = null;
  let checked = checkDocument(c, fallback, names, "read");
  if (saved !== undefined) {
    // A field the schema gained since it was written reads as the default's.
    const filled = isObject(saved) ? { ...fallback, ...saved } : saved;
    const own = checkDocument(c, filled, names, "read");
    if (own.ok) {
      document = filled as Record<string, unknown>;
      checked = own;
    } else
      setAside = `The saved document no longer fits, so the default is in force: ${problem ?? own.reason}`;
  }
  const added = addedRecords(c, contributions, document);
  return {
    feature: feature.name,
    name: c.name,
    project,
    label: c.label ?? c.name,
    description: c.description,
    ...(c.unplaced ? { unplaced: c.unplaced } : {}),
    ...(c.try ? { try: c.try.verb } : {}),
    ...(c.presets ? { presets: c.presets.verb } : {}),
    ...(c.group ? { group: c.group } : {}),
    ...(c.order !== undefined ? { order: c.order } : {}),
    schema: c.schema,
    document,
    default: fallback,
    set: saved !== undefined,
    setAside,
    stale: checked.ok ? checked.stale : [],
    ...(added.length > 0 ? { added } : {}),
    ...names,
  };
}

/**
 * `ctx.reoffer`: a running feature's offered names changed in a project, so
 * core publishes its customisation there again and an open form shows them.
 */
export function reofferEvent(
  db: DatabaseSync,
  running: readonly Feature[],
  feature: string,
  name: string,
  project: string,
): CustomisedEvent | undefined {
  const f = running.find((x) => x.name === feature);
  const c = f?.customisations?.find((x) => x.name === name);
  if (!f || !c) return undefined;
  return {
    type: "hub.customised",
    customisation: item(db, running, { feature: f, customisation: c }, project),
  };
}

// The item travels as JSON; the TypeScript type above is its contract.
const Item = z
  .looseObject({
    feature: z.string(),
    name: z.string(),
    project: z.string(),
    document: z.record(z.string(), z.unknown()),
    default: z.record(z.string(), z.unknown()),
    set: z.boolean(),
    setAside: z.string().nullable(),
    stale: z.array(z.string()),
  })
  .describe(
    "One customisation in one project: feature, name, project, label, description, its schema " +
      "(each field's kind), document (in force), default, set (a document is stored), setAside " +
      "(why a stored one was set aside for the default, or null), stale (names the document uses " +
      "that no longer exist; entries naming them show nothing), and what it offers: parts, " +
      "subjects (name, type, values), labels, and picks (each pick value's names, by " +
      "`field` or `field.key`). try names a read verb that tests a draft document " +
      "({ project, document }) without saving it; presets names a read verb answering whole " +
      "documents to start from ({ project }). A schema field with only shows in the form while " +
      "another field holds one of its values.",
  );

const Target = {
  project: z.string().min(1).describe("The project's id."),
  feature: z.string().min(1).describe("The feature that registers the customisation."),
  name: z.string().min(1).describe("The customisation's name, as hub.customisations lists it."),
};

const VOCABULARY =
  "A document is an object whose fields each have a kind: enum, text (one line), boolean, " +
  'pick (one of the names the item\'s picks lists for it), tone ("", neutral, info, success, ' +
  "warning, danger, waiting or accent), number (a whole number within the schema's min and " +
  "max), records (a list of records of those flat values; " +
  "key is unique, covers and needs name values that must each appear), tree (a list of " +
  "nested nodes: a node holding a children list is a branch with the schema's common and " +
  "branch fields, any other node a leaf with the common and leaf fields and no children key; " +
  "every field is required and keys are exact; the schema's depth limits the levels, max the " +
  "nodes in all, and when it names a key, a non-empty key is unique among siblings; picks in " +
  "nodes are listed as `field.nodeField`), or conditions (a list of entries, each a part's name or " +
  '{ "part", "when"?, "tone"? }; ' +
  'when is a list of conditions that must all hold, each { "on": subject, "is": value }, ' +
  '{ "on", "not": value } or { "on", "empty": true|false }; a subject\'s type allows: enum ' +
  "is/not, choice, text and link is/not/empty, presence empty; is and not match exactly after " +
  "trimming; tone is one of neutral, info, success, warning, danger, waiting). A name may " +
  "appear twice in a list only when every copy has a when. A rules field is a filter: a list of " +
  "rules, each a list of such conditions that must all hold; something passes when any rule " +
  "holds ([[]] always, [] never; the form may word them per field). A layout field is a list of 1 to 6 rows, each " +
  '{ "left": [items], "center": [items], "right": [items], "when"? }; an item is ' +
  '{ "part", "element", options?, "when"?, "priority"? } where element is one the schema\'s ' +
  "elements allows for the part (by its name, or by its type in the item's partTypes; text " +
  "otherwise): text, badge, chip, dot, icon or link. Options, each only on the elements that " +
  "support it: size xs|sm|base (all), weight normal|medium|semibold (not dot), tone " +
  "auto|neutral|info|success|warning|danger|waiting|muted (not link), style soft|outline " +
  "(badge), mono true|false (text, badge), label true|false (shows the field's name; not " +
  "dot), lines 1|2 (the title's text only). priority keep|high|normal|low decides what " +
  "shrinks and hides first when a row is narrow (low first, keep never). The schema's title " +
  "part appears exactly once, with no when or priority, in a row with no when; a part may " +
  "appear twice in one slot only when every copy has a when.";

export function customisationVerbs(running: () => readonly Feature[]): Verb[] {
  const read = defineVerb({
    name: "hub.customisations",
    scope: { project: "project" },
    risk: "read",
    description:
      "Lists the customisations the running features offer for one project (Liquid UI, P8), " +
      "or only one feature's, or the one feature and name pick: each with the document in " +
      "force (the project's own, or the feature's default when none is set or the stored one " +
      "no longer fits, with the reason), the default, whether one is set, the names it marks " +
      `stale, and the parts and subjects it may name. Read one before hub.customise. Reads only. ${VOCABULARY}`,
    input: z.object({
      project: Target.project,
      feature: Target.feature.optional(),
      name: Target.name.optional().describe("With feature: only that customisation."),
    }),
    output: z.object({
      customisations: z.array(Item).describe("The running features' customisations, in order."),
    }),
    run: async ({ project, feature, name }, ctx) => {
      const found: Found[] =
        feature && name
          ? [find(running(), feature, name)]
          : running()
              .filter((f) => !feature || f.name === feature)
              .flatMap((f) =>
                (f.customisations ?? []).map((c) => ({ feature: f, customisation: c })),
              );
      return { customisations: found.map((f) => item(ctx.db, running(), f, project)) };
    },
  });

  const write = defineVerb({
    name: "hub.customise",
    scope: { project: "project" },
    risk: "write",
    description:
      "Sets one customisation of one project to a whole document, checked against its schema " +
      "and the names the feature offers there; null resets it to the feature's default. Every " +
      "open dev-hub window shows the change at once. Read it first with hub.customisations and " +
      `send it back changed. ${VOCABULARY}`,
    input: z.object({
      ...Target,
      document: z
        .record(z.string(), z.unknown())
        .nullable()
        .describe("The whole document, or null to reset to the default."),
    }),
    output: z.object({ customisation: Item }),
    run: async ({ project, feature, name, document }, ctx) => {
      const features = running();
      const found = find(features, feature, name);
      const db = storage(ctx.db);
      if (document === null) {
        db.prepare(
          "DELETE FROM hub_customisations WHERE feature = ? AND name = ? AND project = ?",
        ).run(feature, name, project);
      } else {
        const json = JSON.stringify(document);
        if (Buffer.byteLength(json) > MAX_BYTES)
          throw new VerbFailure(`a document is at most ${MAX_BYTES} bytes`);
        const before = item(ctx.db, features, found, project);
        const checked = checkDocument(found.customisation, document, before, "write");
        if (!checked.ok) throw new VerbFailure(checked.reason);
        db.prepare(
          `INSERT INTO hub_customisations (feature, name, project, document, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (feature, name, project)
           DO UPDATE SET document = excluded.document, updated_at = excluded.updated_at`,
        ).run(feature, name, project, json, new Date().toISOString());
      }
      const written = item(ctx.db, features, found, project);
      const emit = (customisation: CustomisationItem) => {
        const event: CustomisedEvent = { type: "hub.customised", customisation };
        ctx.emit(event);
      };
      emit(written);
      // What reads records from it, in any running feature, offers other names now.
      for (const f of features) {
        for (const other of f.customisations ?? []) {
          if (other !== found.customisation && readsFrom(other, f.name, feature, name))
            emit(item(ctx.db, features, { feature: f, customisation: other }, project));
        }
      }
      return { customisation: written };
    },
  });

  return [read, write];
}
