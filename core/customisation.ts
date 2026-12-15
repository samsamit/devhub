// Liquid UI (P8): a feature's data and views shaped per project as data. A
// feature registers customisations in its manifest: a name, a schema built
// from a fixed vocabulary of kinds, a default, and the parts and subjects its
// condition lists may name. A customisation is a document of names picked
// from what the feature offers; a condition compares one declared subject
// with a value. No callbacks: core reads the registration and nothing else.
//
// This file is pure (no Node, no storage), so the browser can import its
// types: the registration check, the names a registration offers (fixed or
// read from another customisation's records) and the document check.

import {
  ELEMENT_OPTIONS,
  ELEMENTS,
  elementsFor,
  LAYOUT_OPTIONS,
  MAX_ITEMS,
  MAX_ROWS,
  PRIORITIES,
  SLOTS,
  supports,
  type Element,
  type LayoutItem,
  type LayoutKind,
  type LayoutOption,
  type LayoutRow,
} from "./layout.ts";
import { checkTree, checkTreeRegistration } from "./customisation-tree.ts";

/** Core's status tones (`--status-*` in `core/ui/theme.css`): the only styling a document picks. */
export const TONES = ["neutral", "info", "success", "warning", "danger", "waiting"] as const;
export type Tone = (typeof TONES)[number];
/** A `tone` field's values: none, one of core's tones, or the accent (`--primary`). */
export const TONE_CHOICES = ["", ...TONES, "accent"] as const;
export type ToneChoice = (typeof TONE_CHOICES)[number];

/** Each subject type and the operators a condition on it may use. */
export const OPERATORS = {
  enum: ["is", "not"],
  choice: ["is", "not", "empty"],
  text: ["is", "not", "empty"],
  link: ["is", "not", "empty"],
  presence: ["empty"],
} as const;
export type SubjectType = keyof typeof OPERATORS;
export type Operator = "is" | "not" | "empty";

export type Condition =
  | { on: string; is: string }
  | { on: string; not: string }
  | { on: string; empty: boolean };
/** A rule: conditions that must all hold; none always holds. A `rules` value lists them, any one enough. */
export type Rule = Condition[];
/** One entry in a condition list: a part's name, or the part with when it shows and its tone. */
export type Entry = string | { part: string; when?: Condition[]; tone?: Tone };

/**
 * Names read from a list of records in another customisation (e.g. a
 * structure's `fields`): each record's `name` key gives a name, after
 * `prefix`. That customisation must itself read nothing from records. It is
 * the same feature's, or, with `feature`, one of a feature this one
 * `requires`.
 */
export type FromRecords = {
  /** Another feature's customisation: one the registering feature requires. */
  feature?: string;
  customisation: string;
  /** The records field in that customisation's document. */
  list: string;
  /** The record key holding the name. */
  name: string;
  /** Put before each name, e.g. `field.`. */
  prefix?: string;
  /** The record key holding a label for people (the form shows it). */
  label?: string;
  /** The record key holding the record's type. */
  type?: string;
  /** Only records whose type is one of these. */
  onlyTypes?: readonly string[];
  /**
   * Also the records running features add to that list (`contributes`, ADR
   * 0004). Off by default: a reader that writes into the records' owner (a
   * mapping onto ticket fields) must not offer what only a contributor writes.
   */
  added?: true;
};

/** Subjects read from records: each record's type maps to a subject type; records of other types give none. */
export type SubjectsFromRecords = FromRecords & {
  type: string;
  types: Readonly<Record<string, SubjectType>>;
  /** The record key holding a choice's options: one text, split on commas and trimmed. */
  options?: string;
};

/**
 * The names a value may take: a fixed list, or fixed names (with labels for
 * people), names read from records and names the registration offers
 * together.
 */
export type Names =
  | readonly string[]
  | {
      fixed?: readonly string[];
      /** Labels for fixed names ("state.name" → "State"). */
      labels?: Readonly<Record<string, string>>;
      fromRecords?: FromRecords;
      /** A list the registration's `offers` supplies per project (connectors.md 6.3). */
      offered?: string;
    };

/** One name a registration offers in a project, with a label for people. */
export type OfferedName = { name: string; label?: string };

const isList = (n: Names): n is readonly string[] => Array.isArray(n);

type Described = { label?: string; description?: string };

/** A value inside a flat record. */
export type FlatKind = Described &
  /** `valueLabels`: what the form calls a value ("row" → "Side by side"); display only. */
  (
    | { kind: "enum"; values: readonly string[]; valueLabels?: Readonly<Record<string, string>> }
    | { kind: "text"; format?: "name" }
    | { kind: "boolean" }
    /** A name from a list (`values`): refused when unknown on write, marked stale on read. */
    | { kind: "pick"; values: Names }
    /** A colour: none (""), one of core's tones or `accent` (TONE_CHOICES); the form shows swatches. */
    | { kind: "tone" }
    /** A whole number from `min` to `max`. */
    | { kind: "number"; min: number; max: number }
  );

/**
 * Of a tree's node fields: the form disables the input while the node's
 * `field` holds one of `is`, saying `why` beside it; the value stays. Display only.
 */
export type DisabledWhile = { field: string; is: readonly string[]; why?: string };

/** A field of a record: a flat value, or a filter (`rules`) of its own (T-51). */
export type RecordField = FlatKind | (Described & RulesWords & { kind: "rules" });

/** A field of a tree's nodes: a record's field that may be disabled while another holds a value. */
export type NodeField = RecordField & { disabledWhile?: DisabledWhile };

/**
 * What a rules field may call its two special values, for the form to say in
 * place of "[[]]" and "[]": `always` for a list holding one empty rule (every
 * item passes), `never` for no rules (none does). Display only; core checks nothing of them.
 */
export type RulesWords = { always?: string; never?: string };

/** The fixed schema vocabulary; widening it is a board decision (ADR 0017 added `tree`). */
export type Kind = Described &
  (
    | FlatKind
    /**
     * A list of flat records; `key` is unique, `covers` an enum field every
     * value of which appears, `needs` a field each of whose `values` appears.
     */
    | {
        kind: "records";
        /** Flat values. */
        fields: Readonly<Record<string, FlatKind>>;
        key?: string;
        covers?: string;
        needs?: { key: string; values: readonly string[] };
      }
    /** A list of entries naming the customisation's parts, each with an optional `when` and `tone`. */
    | { kind: "conditions" }
    /**
     * A filter: a list of rules, each a list of conditions on the
     * registration's subjects that must all hold. Something passes when any
     * rule holds; an empty rule always holds, no rules let nothing pass.
     */
    | (RulesWords & { kind: "rules" })
    /**
     * A tree of nodes (ADR 0017, docs/specs/tickets.md 8.2). A node holding a
     * `children` list is a branch: its `fields` and `branch` fields, then
     * `children`; any other node is a leaf: `fields` and `leaf` fields, no
     * `children` key. All fields are required and keys are exact, as in
     * records. The same name may be in both `branch` and `leaf` (as other
     * kinds), but then not a pick. `key` (a text field of `fields`) is
     * unique among siblings when not empty. A node sits `depth` levels down at
     * most (checked as each is entered), the whole tree holds at most `max`
     * nodes, `outline` names fields the form shows as chips, and `add` lists
     * whole nodes the form offers to add (checked against the schema when the
     * feature registers). Picks inside nodes are named `<field>.<nodeField>`.
     * A node field may carry `disabledWhile` (the form disables its input while
     * another field of the node holds one of the values; display only).
     */
    | {
        kind: "tree";
        fields: Readonly<Record<string, NodeField>>;
        branch?: Readonly<Record<string, NodeField>>;
        leaf?: Readonly<Record<string, NodeField>>;
        key?: string;
        /**
         * The form keeps a node it adds before a last sibling whose first
         * rules field is [[]] (it takes everything that reaches it, so a node
         * after it would take nothing). Display only: moves go where asked.
         */
        lastTakesRest?: true;
        /** What the problem messages call a node without a name (default "entry"). */
        noun?: string;
        /** What the form's outline calls a node without a name (default "No name"); display only. */
        unnamed?: string;
        depth: number;
        max: number;
        outline?: readonly string[];
        add: readonly { label: string; node: Readonly<Record<string, unknown>> }[];
      }
    /** Rows of left, center and right items, each a part drawn by an element (ADR 0005). */
    | LayoutKind
  );

/** A document is an object; each top-level field has one kind. */
export type CustomisationSchema = Readonly<Record<string, Kind>>;

export type SubjectDeclaration = {
  name: string;
  type: SubjectType;
  label?: string;
  /** For enum and choice subjects: the values a condition may name. */
  values?: Names;
};

export type Customisation = {
  /** Unique in the feature, e.g. `card`. */
  name: string;
  /** What it shapes, for people and the lead. */
  description: string;
  /** The form's title; the name stands in. */
  label?: string;
  /**
   * For people, beside the parts no conditions list names (the form's "Not
   * shown"): what happens to them, e.g. "Fields left out fold under More fields."
   */
  unplaced?: string;
  schema: CustomisationSchema;
  default: Readonly<Record<string, unknown>>;
  /**
   * A read verb of the same feature that core's form calls with the draft
   * (`{ project, document, refresh? }`), answering a `TryResult`: samples,
   * hints, a preview, problems. It never saves.
   */
  try?: { verb: string };
  /**
   * A read verb of the same feature that core's form calls with `{ project }`,
   * answering `{ presets: [{ name, label, description?, document }] }`: whole
   * documents to start a draft from. It never saves.
   */
  presets?: { verb: string };
  /** The group of a project's settings it sits in; the feature's name when not given. */
  group?: string;
  /** Lower comes first within its group, beside the parts features add (default 0). */
  order?: number;
  /** The names a condition list's entries may name. */
  parts?: { fixed?: readonly string[]; fromRecords?: FromRecords };
  /** The subjects a condition may be on. */
  subjects?: { fixed?: readonly SubjectDeclaration[]; fromRecords?: SubjectsFromRecords };
  /**
   * Names the feature keeps per project (its own table), by list name, for
   * picks with `offered`. Synchronous; the feature calls `ctx.reoffer` when
   * one changes. A default may use only fixed names.
   */
  offers?: Readonly<Record<string, (project: string) => readonly OfferedName[]>>;
  /**
   * Values a field held in an older shape, read as the current one: per
   * field, each old value (a name) and the value it stands for now. Applied
   * when a stored document is read, before it is checked; the stored row
   * stays as written until the next save.
   */
  upgrade?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /**
   * A stored document in an older shape, read as the current one (ADR 0005):
   * pure, run before `upgrade` when a stored document is read, with the
   * documents in force of the customisations it reads records from (by
   * `sourceKey`); it returns a current document unchanged. The stored row
   * stays as written until the next save.
   */
  reshape?: (
    stored: Record<string, unknown>,
    sources: Readonly<Record<string, Record<string, unknown>>>,
  ) => Record<string, unknown>;
};

/**
 * What a running feature adds to another feature's customisation (ADR 0004,
 * docs/specs/provided-fields.md 2): records after the document's own in its
 * records fields, and entries at the end of its default's conditions fields.
 * Never part of a stored document. Each record's key (its records field's
 * `key`) must start with `<contributing feature>.`.
 */
export type Contribution = {
  /** The feature whose customisation it adds to. */
  feature: string;
  customisation: string;
  /** Per records field, the records added while the contributor runs. */
  records?: Readonly<Record<string, readonly Readonly<Record<string, string>>[]>>;
  /**
   * Per conditions field, the entries added to the end of the default while
   * the contributor runs; per layout field, the items added at the layout's
   * end (ADR 0005): after the last row's items, or on a new row when the last
   * one holds the title.
   */
  defaults?: Readonly<Record<string, readonly (Entry | LayoutItem)[]>>;
  /**
   * Parts the contributor draws itself (T-24): offered beside the
   * customisation's own while the contributor runs, each with its label and
   * a type the customisation's layout `elements` may name. Each name is
   * `<contributing feature>.<name>`.
   */
  parts?: readonly ContributedPart[];
};

/** A part one feature adds to another's customisation and draws itself (`Contribution.parts`). */
export type ContributedPart = { name: string; label: string; type: string };

/** One record a running feature added to a customisation's records field. */
export type AddedRecord = { feature: string; list: string; record: Record<string, string> };

/** A subject as a project's documents resolve it. */
export type Subject = { name: string; type: SubjectType; label?: string; values?: string[] };

/** What a registration offers in one project: its parts and subjects. */
export type Offered = {
  parts: string[];
  subjects: Subject[];
  /** Labels for names read from records (`field.plan` → "Plan") and for fixed picks. */
  labels: Record<string, string>;
  /** Each `pick` value's names, by where it sits: `field`, or `field.key` in records. */
  picks?: Record<string, string[]>;
  /**
   * Labels of one pick's values, by its path, where they differ from `labels`
   * (a sort key "state" is "State order", a split's "State"): they win there.
   */
  pickLabels?: Record<string, Record<string, string>>;
  /** The type of each part read from records whose source names one (`field.pr` → "link"). */
  partTypes?: Record<string, string>;
};

/** One customisation in one project, as `hub.customisations` lists it and `hub.customised` carries it. */
export type CustomisationItem = {
  feature: string;
  name: string;
  project: string;
  label: string;
  description: string;
  /** The registration's `unplaced`, when it gives one. */
  unplaced?: string;
  /** The registration's `try` verb, when it has one. */
  try?: string;
  /** The registration's `presets` verb, when it has one. */
  presets?: string;
  group?: string;
  order?: number;
  schema: CustomisationSchema;
  /** The document in force: the stored one, or the default. */
  document: Record<string, unknown>;
  default: Record<string, unknown>;
  /** A document is stored for this project. */
  set: boolean;
  /** Why the stored document was set aside for the default, if it was. */
  setAside: string | null;
  /** Names the document in force uses that no longer exist; entries naming them show nothing. */
  stale: string[];
  /**
   * Records running features add beside the document (`contributes`), in
   * order; absent when none does. Read them with the document: they are not in it.
   */
  added?: AddedRecord[];
} & Offered;

const NAME = /^[a-z][a-zA-Z0-9]*$/;
const FIELD_NAME = /^[a-z][a-z0-9_]*$/;
const MAX_LIST = 100;
export const MAX_WHEN = 10;
export const MAX_RULES = 20;
const MAX_TEXT = 200;
/** The most a stored document may take, in bytes of its JSON (the verb refuses more; the form says so before Save). */
export const MAX_DOCUMENT_BYTES = 64 * 1024;

/** The bytes `document` takes stored, as the write counts them. */
export const documentBytes = (document: unknown): number =>
  new TextEncoder().encode(JSON.stringify(document)).length;

/** A `tree` field's kind. */
export type TreeKind = Extract<Kind, { kind: "tree" }>;

/** Every field a tree's nodes may hold, by name (branch and leaf fields of one name count once). */
export const treeFields = (kind: TreeKind): Record<string, NodeField> => ({
  ...kind.branch,
  ...kind.leaf,
  ...kind.fields,
});

type Records = Record<string, unknown>[];

const recordsFrom = (n: Names | undefined): FromRecords[] =>
  n && !isList(n) && n.fromRecords ? [n.fromRecords] : [];

/** Every pick in a schema, by where it sits (`field` or `field.key`). */
function picksIn(schema: CustomisationSchema): [string, Names][] {
  return Object.entries(schema).flatMap(([field, kind]): [string, Names][] => {
    if (kind.kind === "pick") return [[field, kind.values]];
    if (kind.kind !== "records" && kind.kind !== "tree") return [];
    const fields = kind.kind === "tree" ? treeFields(kind) : kind.fields;
    return Object.entries(fields).flatMap(([key, flat]): [string, Names][] =>
      flat.kind === "pick" ? [[`${field}.${key}`, flat.values]] : [],
    );
  });
}

/** Every place `c` reads names from records. */
export const fromRecordsIn = (c: Customisation): FromRecords[] => [
  ...(c.parts?.fromRecords ? [c.parts.fromRecords] : []),
  ...(c.subjects?.fromRecords ? [c.subjects.fromRecords] : []),
  ...(c.subjects?.fixed ?? []).flatMap((s) => recordsFrom(s.values)),
  ...picksIn(c.schema).flatMap(([, n]) => recordsFrom(n)),
];

/** How a source is named among a customisation's documents: `name`, or `feature.name` for another feature's. */
export const sourceKey = (from: Pick<FromRecords, "feature" | "customisation">): string =>
  from.feature ? `${from.feature}.${from.customisation}` : from.customisation;

/** The customisations this one reads records from, as `sourceKey` names them. */
export const sourcesOf = (c: Customisation): string[] => [
  ...new Set(fromRecordsIn(c).map(sourceKey)),
];

/** Whether `c` (registered by `owner`) reads records from `feature`'s customisation `name`. */
export const readsFrom = (c: Customisation, owner: string, feature: string, name: string) =>
  fromRecordsIn(c).some((f) => (f.feature ?? owner) === feature && f.customisation === name);

/** What the registration check knows of the rest: the features this one requires, and its verbs. */
export type RegistrationContext = {
  requires?: readonly string[];
  /** Another feature's registrations, for names read from them. */
  registrations?: (feature: string) => readonly Customisation[] | undefined;
  /** The feature's own verb names, for `try`. */
  verbs?: readonly string[];
};

/** Throws when a feature's registrations don't fit; core runs it when the feature joins. */
export function checkRegistrations(
  feature: string,
  all: readonly Customisation[],
  context: RegistrationContext = {},
): void {
  const where = (c: Customisation) => `feature "${feature}" customisation "${c.name}"`;
  const byName = new Map<string, Customisation>();
  for (const c of all) {
    if (!NAME.test(c.name)) throw new Error(`${where(c)}: name must match ${NAME}`);
    if (byName.has(c.name)) throw new Error(`${where(c)} is registered twice`);
    byName.set(c.name, c);
  }
  for (const c of all) {
    for (const [field, kind] of Object.entries(c.schema)) {
      if (!(kind.kind in KIND_CHECKS))
        throw new Error(`${where(c)}: field "${field}" has unknown kind`);
      if (kind.kind === "layout") {
        for (const [part, elements] of Object.entries(kind.elements)) {
          const odd = elements.find((e) => !(ELEMENTS as readonly string[]).includes(e));
          if (odd !== undefined || elements.length === 0)
            throw new Error(`${where(c)}: "${field}" gives "${part}" unknown element "${odd}"`);
        }
      }
      if (kind.kind === "records") {
        for (const k of [kind.key, kind.covers, kind.needs?.key].filter((k) => k !== undefined)) {
          if (!(k in kind.fields)) throw new Error(`${where(c)}: "${field}" has no key "${k}"`);
        }
      }
      if (kind.kind === "tree") checkTreeRegistration(where(c), field, kind);
      const flats =
        kind.kind === "records"
          ? Object.values(kind.fields)
          : kind.kind === "tree"
            ? [
                ...Object.values(kind.fields),
                ...Object.values(kind.branch ?? {}),
                ...Object.values(kind.leaf ?? {}),
              ]
            : [kind];
      if (flats.some((f) => f.kind === "number" && f.min > f.max))
        throw new Error(`${where(c)}: "${field}" has a number with its min above its max`);
    }
    for (const field of Object.keys(c.upgrade ?? {})) {
      if (!(field in c.schema))
        throw new Error(`${where(c)}: upgrade names "${field}", which isn't a field`);
    }
    for (const [at, n] of picksIn(c.schema)) {
      if (!isList(n) && n.offered !== undefined && !c.offers?.[n.offered])
        throw new Error(
          `${where(c)}: "${at}" picks offered "${n.offered}", which it doesn't offer`,
        );
    }
    if (c.try) {
      const own = c.try.verb.startsWith(`${feature}.`);
      if (!own || (context.verbs && !context.verbs.includes(c.try.verb)))
        throw new Error(`${where(c)}: try names "${c.try.verb}", which isn't one of its verbs`);
    }
    if (c.presets) {
      const own = c.presets.verb.startsWith(`${feature}.`);
      if (!own || (context.verbs && !context.verbs.includes(c.presets.verb)))
        throw new Error(
          `${where(c)}: presets names "${c.presets.verb}", which isn't one of its verbs`,
        );
    }
    for (const from of fromRecordsIn(c)) {
      const other = from.feature !== undefined && from.feature !== feature;
      if (other && !(context.requires ?? []).includes(from.feature!)) {
        throw new Error(
          `${where(c)} reads records from feature "${from.feature}", which it doesn't require`,
        );
      }
      const source = other
        ? context.registrations?.(from.feature!)?.find((x) => x.name === from.customisation)
        : byName.get(from.customisation);
      const list = source?.schema[from.list];
      if (!source || source === c || list?.kind !== "records") {
        throw new Error(
          `${where(c)} reads records from "${sourceKey(from)}.${from.list}", which isn't ` +
            "a records field of another customisation",
        );
      }
      if (sourcesOf(source).length > 0) {
        throw new Error(
          `${where(c)}: "${source.name}" reads records itself; only one step is allowed`,
        );
      }
      for (const key of [from.name, from.label, from.type, (from as SubjectsFromRecords).options]) {
        if (key !== undefined && !(key in list.fields))
          throw new Error(`${where(c)}: "${from.list}" records have no key "${key}"`);
      }
    }
    const sources = Object.fromEntries(
      fromRecordsIn(c).map((from) => {
        const other = from.feature !== undefined && from.feature !== feature;
        const source = other
          ? context.registrations?.(from.feature!)?.find((x) => x.name === from.customisation)
          : byName.get(from.customisation);
        return [sourceKey(from), source!.default as Record<string, unknown>];
      }),
    );
    const names = offered(c, sources);
    const checked = checkDocument(c, c.default, names, "write");
    if (!checked.ok)
      throw new Error(`${where(c)}: the default doesn't fit its schema: ${checked.reason}`);
    for (const [field, kind] of Object.entries(c.schema)) {
      if (kind.kind !== "tree") continue;
      for (const [i, add] of kind.add.entries()) {
        const one = checkDocument(c, { ...c.default, [field]: [add.node] }, names, "write");
        if (!one.ok)
          throw new Error(
            `${where(c)}: "${field}" add ${i + 1} ("${add.label}") doesn't fit: ${one.reason}`,
          );
      }
    }
    const current = c.reshape?.(c.default as Record<string, unknown>, sources);
    if (current && JSON.stringify(current) !== JSON.stringify(c.default))
      throw new Error(`${where(c)}: reshape must return a current document unchanged`);
    for (const [field, from] of Object.entries(c.upgrade ?? {})) {
      for (const [old, to] of Object.entries(from)) {
        const up = checkDocument(c, { ...c.default, [field]: to }, names, "write");
        if (!up.ok)
          throw new Error(`${where(c)}: upgrade's "${field}" "${old}" doesn't fit: ${up.reason}`);
      }
    }
  }
}

const recordsOf = (doc: Record<string, unknown> | undefined, list: string): Records => {
  const value = doc?.[list];
  return Array.isArray(value)
    ? value.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
    : [];
};

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function namesFrom(from: FromRecords, docs: Record<string, Record<string, unknown>>): Records {
  return recordsOf(docs[sourceKey(from)], from.list).filter(
    (r) =>
      (from.added === true || !ADDED.has(r)) &&
      text(r[from.name]) !== "" &&
      (from.onlyTypes === undefined || from.onlyTypes.includes(text(r[from.type ?? ""]))),
  );
}

/**
 * What `c` offers in a project, given the documents in force of the
 * customisations it reads records from (by name). Without `project` (the
 * registration check) a pick offers no names of the registration's `offers`.
 */
export function offered(
  c: Customisation,
  docs: Record<string, Record<string, unknown>>,
  project?: string,
): Offered {
  const labels: Record<string, string> = {};
  const read = (from: FromRecords): string[] =>
    namesFrom(from, docs).map((r) => {
      const name = `${from.prefix ?? ""}${text(r[from.name])}`;
      const label = from.label ? text(r[from.label]) : "";
      if (label) labels[name] = label;
      return name;
    });
  const names = (n: Names): string[] => {
    if (isList(n)) return [...n];
    for (const [name, label] of Object.entries(n.labels ?? {})) labels[name] = label;
    const supplied =
      n.offered !== undefined && project !== undefined
        ? (c.offers?.[n.offered]?.(project) ?? [])
        : [];
    for (const o of supplied) if (o.label) labels[o.name] = o.label;
    return [
      ...new Set([
        ...(n.fixed ?? []),
        ...(n.fromRecords ? read(n.fromRecords) : []),
        ...supplied.map((o) => o.name),
      ]),
    ];
  };
  const subjects: Subject[] = (c.subjects?.fixed ?? []).map((s) => ({
    name: s.name,
    type: s.type,
    ...(s.label ? { label: s.label } : {}),
    ...(s.values ? { values: names(s.values) } : {}),
  }));
  const fromSubjects = c.subjects?.fromRecords;
  if (fromSubjects) {
    for (const r of namesFrom(fromSubjects, docs)) {
      const type = fromSubjects.types[text(r[fromSubjects.type])];
      if (!type) continue;
      const name = `${fromSubjects.prefix ?? ""}${text(r[fromSubjects.name])}`;
      const label = fromSubjects.label ? text(r[fromSubjects.label]) : "";
      if (label) labels[name] = label;
      const split = fromSubjects.options ? text(r[fromSubjects.options]).split(",") : [];
      const values = split.map((v) => v.trim()).filter((v) => v !== "");
      subjects.push({
        name,
        type,
        ...(label ? { label } : {}),
        ...(type === "choice" ? { values } : {}),
      });
    }
  }
  const fromParts = c.parts?.fromRecords;
  const parts = [...(c.parts?.fixed ?? []), ...(fromParts ? read(fromParts) : [])];
  const picks = Object.fromEntries(picksIn(c.schema).map(([at, n]) => [at, names(n)]));
  const pickLabels = Object.fromEntries(
    picksIn(c.schema).flatMap(([at, n]) =>
      !isList(n) && n.labels && Object.keys(n.labels).length > 0 ? [[at, { ...n.labels }]] : [],
    ),
  );
  const typed = fromParts?.type;
  const partTypes = typed
    ? Object.fromEntries(
        namesFrom(fromParts, docs).map((r) => [
          `${fromParts.prefix ?? ""}${text(r[fromParts.name])}`,
          text(r[typed]),
        ]),
      )
    : undefined;
  return {
    parts: [...new Set(parts)],
    subjects: dedupe(subjects),
    labels,
    picks,
    ...(Object.keys(pickLabels).length > 0 ? { pickLabels } : {}),
    ...(partTypes ? { partTypes } : {}),
  };
}

const dedupe = (subjects: Subject[]) =>
  subjects.filter((s, i) => subjects.findIndex((t) => t.name === s.name) === i);

/**
 * "write" refuses names that don't exist; "read" keeps the document and lists
 * them as stale (each entry naming one shows nothing). Shape is checked alike.
 */
export type CheckMode = "read" | "write";
export type Checked = { ok: true; stale: string[] } | { ok: false; reason: string };

export type Scope = {
  offered: Offered;
  mode: CheckMode;
  stale: Set<string>;
  /** Where in the document, for the reason. */
  at: string;
};

export class Misfit extends Error {
  /** A tree node's path in words is already in the message. */
  worded = false;
}
export const fail = (s: Scope, why: string): never => {
  throw new Misfit(`${s.at}: ${why}`);
};

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A name the document picks: refused when writing, stale when reading. */
function known(s: Scope, name: string, among: readonly string[], what: string): boolean {
  if (among.includes(name)) return true;
  if (s.mode === "write")
    fail(s, `"${name}" is no ${what} here (one of: ${among.join(", ") || "none"})`);
  s.stale.add(name);
  return false;
}

export function list(s: Scope, value: unknown): unknown[] {
  if (!Array.isArray(value)) fail(s, "must be a list");
  if ((value as unknown[]).length > MAX_LIST) fail(s, `at most ${MAX_LIST} entries`);
  return value as unknown[];
}

/** `path` is where the value sits (`field`, or `field.key` in records), for a pick's names. */
export function checkFlat(s: Scope, kind: FlatKind, value: unknown, path = ""): void {
  if (kind.kind === "pick") {
    if (typeof value !== "string") fail(s, "must be a name");
    known(s, value as string, s.offered.picks?.[path] ?? [], "choice");
  } else if (kind.kind === "boolean") {
    if (typeof value !== "boolean") fail(s, "must be true or false");
  } else if (kind.kind === "tone") {
    if (typeof value !== "string" || !(TONE_CHOICES as readonly string[]).includes(value))
      fail(s, `must be one of: ${TONE_CHOICES.join(", ")}`);
  } else if (kind.kind === "number") {
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < kind.min ||
      value > kind.max
    )
      fail(s, `must be a whole number from ${kind.min} to ${kind.max}`);
  } else if (kind.kind === "enum") {
    if (typeof value !== "string" || !kind.values.includes(value))
      fail(s, `must be one of: ${kind.values.join(", ")}`);
  } else {
    if (typeof value !== "string") fail(s, "must be text");
    const v = value as string;
    if (v.length > MAX_TEXT) fail(s, `at most ${MAX_TEXT} characters`);
    if (/[\n\r]/.test(v)) fail(s, "must be one line");
    if (kind.format === "name" && !FIELD_NAME.test(v))
      fail(s, `"${v}" must be a name: lowercase letters, digits and _, starting with a letter`);
  }
}

export function exactKeys(s: Scope, value: Record<string, unknown>, allowed: readonly string[]) {
  const extra = Object.keys(value).find((k) => !allowed.includes(k));
  if (extra !== undefined) fail(s, `unknown key "${extra}"`);
}

function checkCondition(s: Scope, value: unknown): void {
  if (!isObject(value) || typeof value.on !== "string") fail(s, 'must be { "on": subject, ... }');
  const c = value as Record<string, unknown>;
  const ops = (["is", "not", "empty"] as const).filter((op) => op in c);
  if (ops.length !== 1) fail(s, 'needs exactly one of "is", "not", "empty"');
  exactKeys(s, c, ["on", ...ops]);
  const op = ops[0]!;
  if (op === "empty" ? typeof c.empty !== "boolean" : typeof c[op] !== "string")
    fail(s, op === "empty" ? '"empty" must be true or false' : `"${op}" must be text`);
  const on = c.on as string;
  const subjects = s.offered.subjects;
  if (
    !known(
      s,
      on,
      subjects.map((x) => x.name),
      "subject",
    )
  )
    return;
  const subject = subjects.find((x) => x.name === on)!;
  if (!(OPERATORS[subject.type] as readonly string[]).includes(op)) {
    if (s.mode === "write")
      fail(s, `"${on}" allows ${OPERATORS[subject.type].join(", ")}, not "${op}"`);
    s.stale.add(on);
    return;
  }
  if (op !== "empty" && subject.values)
    known(s, (c[op] as string).trim(), subject.values, `value of "${on}"`);
}

function checkWhen(s: Scope, value: unknown): void {
  const when = list(s, value);
  if (when.length > MAX_WHEN) fail(s, `at most ${MAX_WHEN} conditions`);
  for (const [j, c] of when.entries()) checkCondition({ ...s, at: `${s.at}[${j}]` }, c);
}

/**
 * Checks a condition list on its own, for server code that holds a list of
 * subjects rather than a customisation (a trigger's conditions). It checks as
 * a write does, with the same rules as a customisation's `when`: a subject
 * that isn't offered, an operator its type doesn't allow, a value it doesn't
 * offer, an unknown key and a list over MAX_WHEN are refused. A customisation
 * text field's limits hold for the `is`/`not` values too: at most MAX_TEXT
 * characters and one line. The answer is `{ ok: true, when }` (the list, typed)
 * or `{ ok: false, reason }`, the reason naming where (`when[1]: ...`) for a
 * verb to throw as is.
 */
export function checkConditions(
  when: unknown,
  subjects: readonly Subject[],
): { ok: true; when: Condition[] } | { ok: false; reason: string } {
  const s: Scope = {
    offered: { parts: [], subjects: [...subjects], labels: {} },
    mode: "write",
    stale: new Set(),
    at: "when",
  };
  try {
    checkWhen(s, when);
    for (const [j, c] of (when as Record<string, unknown>[]).entries()) {
      for (const op of ["is", "not"] as const) {
        const v = c[op];
        if (typeof v !== "string") continue;
        const at = { ...s, at: `${s.at}[${j}]` };
        if (v.length > MAX_TEXT) fail(at, `at most ${MAX_TEXT} characters`);
        if (/[\n\r]/.test(v)) fail(at, "must be one line");
      }
    }
    return { ok: true, when: when as Condition[] };
  } catch (error) {
    if (error instanceof Misfit) return { ok: false, reason: error.message };
    throw error;
  }
}

export function checkRules(s: Scope, value: unknown): void {
  const rules = list(s, value);
  if (rules.length > MAX_RULES) fail(s, `at most ${MAX_RULES} rules`);
  for (const [i, rule] of rules.entries()) checkWhen({ ...s, at: `${s.at}[${i}]` }, rule);
}

function checkEntries(s: Scope, value: unknown): void {
  const copies = new Map<string, boolean[]>();
  for (const [i, entry] of list(s, value).entries()) {
    const e: Scope = { ...s, at: `${s.at}[${i}]` };
    let part: string;
    let when: unknown[] = [];
    if (typeof entry === "string") part = entry;
    else {
      if (!isObject(entry) || typeof entry.part !== "string")
        fail(e, 'must be a name or { "part": name, "when"?, "tone"? }');
      const r = entry as Record<string, unknown>;
      exactKeys(e, r, ["part", "when", "tone"]);
      part = r.part as string;
      if (r.tone !== undefined && !TONES.includes(r.tone as Tone))
        fail(e, `tone must be one of: ${TONES.join(", ")}`);
      if (r.when !== undefined) {
        checkWhen({ ...e, at: `${e.at}.when` }, r.when);
        when = r.when as unknown[];
      }
    }
    known(e, part, s.offered.parts, "part");
    copies.set(part, [...(copies.get(part) ?? []), when.length > 0]);
  }
  for (const [part, conditional] of copies) {
    if (conditional.length > 1 && conditional.includes(false))
      fail(s, `"${part}" appears more than once; then every copy needs a "when"`);
  }
}

/** One layout item: its part, an element the part may use, and only that element's options. */
function checkItem(s: Scope, kind: LayoutKind, value: unknown): { part: string; when: boolean } {
  if (!isObject(value) || typeof value.part !== "string")
    fail(s, 'must be an item: { "part": name, "element": ..., options? }');
  const item = value as Record<string, unknown>;
  const options = Object.keys(LAYOUT_OPTIONS) as LayoutOption[];
  exactKeys(s, item, ["part", "element", ...options, "when", "priority"]);
  const part = item.part as string;
  if (item.element === undefined) fail(s, "needs an element");
  if (!(ELEMENTS as readonly string[]).includes(item.element as string))
    fail(s, `element must be one of: ${ELEMENTS.join(", ")}`);
  const element = item.element as Element;
  for (const option of options) {
    if (item[option] === undefined) continue;
    const values = LAYOUT_OPTIONS[option];
    if (
      values === "boolean"
        ? typeof item[option] !== "boolean"
        : !(values as readonly unknown[]).includes(item[option])
    )
      fail(
        s,
        `${option} must be ${values === "boolean" ? "true or false" : `one of: ${values.join(", ")}`}`,
      );
  }
  if (item.priority !== undefined && !(PRIORITIES as readonly unknown[]).includes(item.priority))
    fail(s, `priority must be one of: ${PRIORITIES.join(", ")}`);
  if (item.when !== undefined) checkWhen({ ...s, at: `${s.at}.when` }, item.when);
  if (part === kind.title && (item.when !== undefined || item.priority !== undefined))
    fail(s, `"${part}" always shows: it takes no "when" and no "priority"`);
  const conditional = Array.isArray(item.when) && item.when.length > 0;
  if (!known(s, part, s.offered.parts, "part")) return { part, when: conditional };
  const allowed = elementsFor(kind, part, s.offered.partTypes);
  // A part whose type changed since (a field made a choice) keeps its item on read: the
  // view draws it with the part's first element, ignoring what that one doesn't support.
  if (!allowed.includes(element)) {
    if (s.mode === "write") fail(s, `"${part}" may be ${allowed.join(", ")}, not ${element}`);
  } else {
    const odd = options.find((o) => item[o] !== undefined && !supports(kind, part, element, o));
    if (odd !== undefined)
      fail(s, `${element} has no "${odd}" here (it has: ${ELEMENT_OPTIONS[element].join(", ")})`);
  }
  return { part, when: conditional };
}

function checkLayout(s: Scope, kind: LayoutKind, value: unknown): void {
  const rows = list(s, value);
  if (rows.length < 1 || rows.length > MAX_ROWS) fail(s, `needs 1 to ${MAX_ROWS} rows`);
  let titles = 0;
  for (const [i, r] of rows.entries()) {
    const at: Scope = { ...s, at: `${s.at}[${i}]` };
    if (!isObject(r)) fail(at, "must be a row: { left, center, right, when? }");
    const row = r as Record<string, unknown>;
    exactKeys(at, row, [...SLOTS, "when"]);
    if (row.when !== undefined) checkWhen({ ...at, at: `${at.at}.when` }, row.when);
    let holdsTitle = false;
    for (const slot of SLOTS) {
      if (!(slot in row)) fail(at, `needs "${slot}"`);
      const where: Scope = { ...at, at: `${at.at}.${slot}` };
      if (!Array.isArray(row[slot])) fail(where, "must be a list");
      const items = row[slot] as unknown[];
      if (items.length > MAX_ITEMS) fail(where, `at most ${MAX_ITEMS} items`);
      // As in a conditions list: within one slot a part shows once, so copies need a when.
      const copies = new Map<string, boolean[]>();
      for (const [j, value] of items.entries()) {
        const { part, when } = checkItem({ ...at, at: `${at.at}.${slot}[${j}]` }, kind, value);
        if (part === kind.title) {
          titles++;
          holdsTitle = true;
        }
        copies.set(part, [...(copies.get(part) ?? []), when]);
      }
      for (const [part, conditional] of copies) {
        if (conditional.length > 1 && conditional.includes(false))
          fail(where, `"${part}" appears more than once; then every copy needs a "when"`);
      }
    }
    if (holdsTitle && Array.isArray(row.when) && row.when.length > 0)
      fail(at, `the title's row always shows: it takes no "when"`);
  }
  if (titles !== 1) fail(s, `holds "${kind.title}" exactly once`);
}

const KIND_CHECKS: Record<
  Kind["kind"],
  (s: Scope, kind: never, value: unknown, field: string) => void
> = {
  boolean: checkFlat,
  tone: checkFlat,
  number: checkFlat,
  enum: checkFlat,
  text: checkFlat,
  pick: checkFlat,
  records: (s, kind: Extract<Kind, { kind: "records" }>, value, field) => {
    const records = list(s, value);
    for (const [i, r] of records.entries()) {
      const at = `${s.at}[${i}]`;
      if (!isObject(r)) fail({ ...s, at }, "must be a record");
      const rec = r as Record<string, unknown>;
      exactKeys({ ...s, at }, rec, Object.keys(kind.fields));
      for (const [key, flat] of Object.entries(kind.fields)) {
        if (!(key in rec)) fail({ ...s, at }, `needs "${key}"`);
        checkFlat({ ...s, at: `${at}.${key}` }, flat, rec[key], `${field}.${key}`);
      }
    }
    const values = (key: string) => records.map((r) => (r as Record<string, unknown>)[key]);
    if (kind.key && new Set(values(kind.key)).size !== records.length)
      fail(s, `each "${kind.key}" must be unique`);
    const covers = kind.covers ? kind.fields[kind.covers] : undefined;
    if (covers?.kind === "enum") {
      const missing = covers.values.find((v) => !values(kind.covers!).includes(v));
      if (missing !== undefined) fail(s, `needs at least one with ${kind.covers} "${missing}"`);
    }
    const needed = kind.needs?.values.find((v) => !values(kind.needs!.key).includes(v));
    if (needed !== undefined) fail(s, `needs at least one with ${kind.needs!.key} "${needed}"`);
  },
  tree: (s, kind: TreeKind, value, field) => checkTree(s, kind, value, field),
  conditions: (s, _kind, value) => checkEntries(s, value),
  rules: (s, _kind, value) => checkRules(s, value),
  layout: (s, kind: LayoutKind, value) => checkLayout(s, kind, value),
};

/** The records `withAdded` puts in a document, so a reader without `added` leaves them out. */
const ADDED = new WeakSet<object>();
/** Misfit records already logged, so a read on every call says it once. */
const LOGGED = new Set<string>();

/**
 * The records `contributions` (each with its contributing feature) add to
 * `c`'s records fields: only those whose key starts with `<feature>.`, that
 * fit the record's fields (any one-line text where the field is text), and
 * whose key neither the document nor an earlier record has.
 */
export function addedRecords(
  c: Customisation,
  contributions: readonly { feature: string; contribution: Contribution }[],
  doc: Record<string, unknown>,
): AddedRecord[] {
  const out: AddedRecord[] = [];
  for (const { feature, contribution } of contributions) {
    for (const [list, records] of Object.entries(contribution.records ?? {})) {
      const kind = c.schema[list];
      if (kind?.kind !== "records" || !kind.key) continue;
      const key = kind.key;
      const taken = new Set([
        ...recordsOf(doc, list).map((r) => r[key]),
        ...out.filter((a) => a.list === list).map((a) => a.record[key]),
      ]);
      for (const record of records) {
        const name = record[key];
        const fits =
          typeof name === "string" &&
          name.startsWith(`${feature}.`) &&
          FIELD_NAME.test(name.slice(feature.length + 1)) &&
          !taken.has(name) &&
          Object.keys(record).length === Object.keys(kind.fields).length &&
          Object.entries(kind.fields).every(([k, flat]) => {
            const v = record[k];
            if (typeof v !== "string" || v.length > MAX_TEXT || /[\n\r]/.test(v)) return false;
            return flat.kind !== "enum" || flat.values.includes(v);
          });
        if (!fits) {
          const where = `${feature} → ${contribution.feature}.${c.name}.${list}: ${JSON.stringify(record)}`;
          if (!LOGGED.has(where)) {
            LOGGED.add(where);
            console.error(`dev-hub: a contributed record doesn't fit, left out (${where})`);
          }
          continue;
        }
        taken.add(name);
        out.push({ feature, list, record: { ...record } });
      }
    }
  }
  return out;
}

/**
 * `names` with the parts `contributions` add (T-24): only those named
 * `<feature>.<name>` that no part offered already has, each with its label
 * and type.
 */
export function withContributedParts(
  names: Offered,
  contributions: readonly { feature: string; contribution: Contribution }[],
): Offered {
  const parts = [...names.parts];
  const labels = { ...names.labels };
  const partTypes = { ...names.partTypes };
  for (const { feature, contribution } of contributions) {
    for (const part of contribution.parts ?? []) {
      const name = typeof part?.name === "string" ? part.name : "";
      const fits =
        name.startsWith(`${feature}.`) &&
        FIELD_NAME.test(name.slice(feature.length + 1)) &&
        !parts.includes(name) &&
        typeof part.label === "string" &&
        typeof part.type === "string";
      if (!fits) {
        const where = `${feature} → ${contribution.feature}.${contribution.customisation}: ${JSON.stringify(part)}`;
        if (!LOGGED.has(where)) {
          LOGGED.add(where);
          console.error(`dev-hub: a contributed part doesn't fit, left out (${where})`);
        }
        continue;
      }
      parts.push(name);
      labels[name] = part.label;
      partTypes[name] = part.type;
    }
  }
  if (parts.length === names.parts.length) return names;
  return { ...names, parts, labels, partTypes };
}

/**
 * A document with the added records after its own, for reading names from
 * it: only a `fromRecords` with `added` reads them.
 */
export function withAdded(
  doc: Record<string, unknown>,
  added: readonly AddedRecord[],
): Record<string, unknown> {
  if (added.length === 0) return doc;
  const out = { ...doc };
  for (const a of added) {
    const record = { ...a.record };
    ADDED.add(record);
    out[a.list] = [...recordsOf(out, a.list), record];
  }
  return out;
}

/**
 * `c`'s default with the entries contributions add to its conditions fields,
 * each kept only when the default still fits with it (a name not offered is
 * left out).
 */
export function defaultWith(
  c: Customisation,
  contributions: readonly Contribution[],
  names: Offered,
): Record<string, unknown> {
  let doc: Record<string, unknown> = { ...c.default };
  for (const contribution of contributions) {
    for (const [field, entries] of Object.entries(contribution.defaults ?? {})) {
      const kind = c.schema[field];
      if (kind?.kind !== "conditions" && kind?.kind !== "layout") continue;
      for (const entry of entries) {
        const own = Array.isArray(doc[field]) ? (doc[field] as unknown[]) : [];
        const value =
          kind.kind === "layout"
            ? atLayoutEnd(own as LayoutRow[], entry as LayoutItem, kind.title)
            : [...own, entry];
        const next = { ...doc, [field]: value };
        if (checkDocument(c, next, names, "write").ok) doc = next;
      }
    }
  }
  return doc;
}

/** A layout with `item` at its end: after the last row's items, or on a new row when that one holds the title. */
function atLayoutEnd(rows: readonly LayoutRow[], item: LayoutItem, title: string): LayoutRow[] {
  const last = rows.at(-1);
  const items = (r: LayoutRow) => [...(r.left ?? []), ...(r.center ?? []), ...(r.right ?? [])];
  if (!last || items(last).some((i) => i.part === title))
    return [...rows, { left: [item], center: [], right: [] }];
  const slot = last.right?.length ? "right" : last.center?.length ? "center" : "left";
  return [...rows.slice(0, -1), { ...last, [slot]: [...(last[slot] ?? []), item] }];
}

/**
 * A stored document reshaped (`c.reshape`), with the old values `c.upgrade`
 * names read as their current ones. A reshape that can't read it leaves it as
 * stored and says why in `problem`: the check then sets it aside with that reason.
 */
export function upgraded(
  c: Customisation,
  saved: unknown,
  sources: Readonly<Record<string, Record<string, unknown>>> = {},
): { document: unknown; problem?: string } {
  if (!isObject(saved)) return { document: saved };
  let doc: Record<string, unknown>;
  let problem: string | undefined;
  try {
    doc = c.reshape ? { ...c.reshape(saved, sources) } : { ...saved };
  } catch (e) {
    doc = { ...saved };
    problem = e instanceof Error ? e.message : String(e);
  }
  for (const [field, from] of Object.entries(c.upgrade ?? {})) {
    const old = doc[field];
    if (typeof old === "string" && Object.hasOwn(from, old)) doc[field] = from[old];
  }
  return { document: doc, ...(problem ? { problem } : {}) };
}

/** Checks a document against `c`'s schema and the names it offers. */
export function checkDocument(
  c: Customisation,
  document: unknown,
  names: Offered,
  mode: CheckMode,
): Checked {
  const stale = new Set<string>();
  try {
    const root: Scope = { offered: names, mode, stale, at: "document" };
    if (!isObject(document)) fail(root, "must be an object");
    const doc = document as Record<string, unknown>;
    exactKeys(root, doc, Object.keys(c.schema));
    for (const [field, kind] of Object.entries(c.schema)) {
      const s = { ...root, at: field };
      if (!(field in doc)) fail(s, "is missing");
      KIND_CHECKS[kind.kind](s, kind as never, doc[field], field);
    }
    return { ok: true, stale: [...stale] };
  } catch (error) {
    if (error instanceof Misfit) return { ok: false, reason: error.message };
    throw error;
  }
}
