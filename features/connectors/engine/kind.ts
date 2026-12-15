// The connector interface (docs/specs/connectors.md 3): what one kind of
// system (Linear, the person's own command) answers to the engine. A kind is a
// module of this feature, never a feature of its own (D8); adding one is a
// folder under kinds/ and a line in kinds/index.ts. The engine owns polling,
// backoff, the cursor's storage, the mapping, detaching and the outbox; a
// kind only reads and writes its system and says which kind of failure it met.

/** A setup or rule field, as data: the form is drawn from it (13.1). */
export type SetupField = {
  /** a-z0-9_ */
  name: string;
  label: string;
  type: "text" | "secret" | "choice" | "boolean" | "path" | "args";
  help?: string;
  required?: boolean;
  choices?: { value: string; label: string }[];
};

export type SetupValue = string | boolean | string[];

/** The part of `fetch` a kind uses; the global `fetch` fits, and so does a fake. */
export type Fetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string },
) => Promise<{
  status: number;
  headers: { get: (name: string) => string | null };
  text: () => Promise<string>;
}>;

/** A secret as core's store hands it out; read inside the call only. */
export type Secret = { reveal: () => string };

/** One connection as a kind sees it. */
export type Conn = {
  id: string;
  /** The non-secret setup values. */
  values: Record<string, SetupValue>;
  /** What the last `check` taught (Linear: the key's user and workspace; Custom: `describe`). */
  learned: Record<string, unknown>;
  secret: () => Promise<Secret | null>;
  fetch: Fetch;
  now: () => number;
  /** Where a kind may keep files: `$DEV_HUB_HOME/connectors/<id>/`. */
  folder: string;
};

export type KindState = {
  name: string;
  category: "open" | "done";
  position?: number;
  /** The kind's own id for it, handed back through `Link.states`. */
  id?: string;
};

/** What a project follows: the target, its entry rule, and its states as last read. */
export type Link = {
  target: string;
  rule: Record<string, string | boolean>;
  states: KindState[];
};

export type Target = { id: string; key?: string; name: string; states?: KindState[] };

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type SourceRecord = {
  /** Stable within the connection, never reused. */
  id: string;
  /** Changes whenever the record changes; compared for equality only. */
  version: string;
  /** The handle the ticket shows (ENG-123). */
  key?: string;
  url?: string;
  title: string;
  state: { name: string; category: "open" | "done" };
  /** Whether the link's entry rule takes it now. */
  matches: boolean;
  /** Detach with this note. */
  gone?: { why: "deleted" | "moved" | "inaccessible"; note: string };
  /** Free-form; the catalogue's values are read from here. */
  data: Record<string, Json>;
  /** Display-only lines the ticket shows (Assignee, Priority). */
  details?: { label: string; value: string }[];
};

export type Page = {
  records: SourceRecord[];
  next: string | null;
  /** Stored once every page is applied; opaque to the engine. */
  cursor: string | null;
  /** These pages hold every record the target has (12.3). */
  complete?: boolean;
  /** How many records the source gave that couldn't be read (skipped). */
  skipped?: number;
};

export type SourceComment = {
  id: string;
  record: string;
  author: string;
  at: string;
  body: string;
};
export type CommentPage = { comments: SourceComment[]; next: string | null; cursor: string | null };

export type ValueType = "text" | "markdown" | "number" | "date" | "list";
export type CatalogueEntry = {
  name: string;
  label: string;
  type: ValueType;
  /** Other words a project's field may be called for it (suggestions). */
  words: string[];
};

/** One ticket as an enrichment's command is asked about it (enrichment.md 3). */
export type EnrichTicket = {
  key: string;
  number: number;
  title: string;
  state: string;
  category: "open" | "done";
  fields: Record<string, string>;
  source: { key: string; url?: string } | null;
};

export type Change = {
  title?: string;
  /** The kind's state name. */
  state?: string;
  /** By catalogue name, worked out by the mapping run backwards. */
  values?: Record<string, string | null>;
};

export type Check = {
  /** Who the credential acts as, in words. */
  account: string;
  canWrite: boolean | null;
  note?: string;
  /** The system's own id for what the credential reaches: a second add of it replaces the first. */
  id?: string;
  /** A name for the connection when the person gives none (Linear's workspace). */
  name?: string;
  /** Kept on the connection and handed back as `Conn.learned`. */
  learned?: Record<string, unknown>;
};

export type Connector = {
  kind: string;
  label: string;
  /** What one record is called for people ("issue"); "record" when not given. */
  noun?: { one: string; many: string };
  /** The connection's form; at most one field is `secret`. */
  setup: SetupField[];
  /** How often a link polls, in ms. */
  interval: (conn: Conn) => number;
  /** The link's entry rule fields. */
  rule: (conn: Conn) => SetupField[];
  /** What dev-hub may write back: catalogue names, plus "title", "state" and "comments". */
  writes: (conn: Conn) => string[];
  check(conn: Conn): Promise<Check>;
  targets(conn: Conn): Promise<Target[]>;
  /** Records changed since `cursor`; `cursor: null` is the first sync (the entry rule may narrow it). */
  changed(conn: Conn, link: Link, cursor: string | null, page: string | null): Promise<Page>;
  get(
    conn: Conn,
    link: Link,
    ids: string[],
  ): Promise<{ records: SourceRecord[]; missing: string[] }>;
  /** Up to `count` of the target's latest open records, the rule's first (the mapping's samples). */
  samples(
    conn: Conn,
    link: Link,
    count: number,
  ): Promise<{ records: SourceRecord[]; fallback: boolean }>;
  catalogue(conn: Conn, link: Link, samples: SourceRecord[]): CatalogueEntry[];
  /** What runs, as a hash: set when the person saves, checked before each use (the pin, 9.2). */
  fingerprint?(conn: Conn): Promise<string>;
  push?(conn: Conn, link: Link, id: string, change: Change): Promise<SourceRecord>;
  /** Whether the connection fills fields on tickets (an enrichment, enrichment.md 3). */
  enriches?(conn: Conn): boolean;
  /** Its values for one ticket, by catalogue name; a name left out or null clears its field. */
  enrich?(conn: Conn, ticket: EnrichTicket): Promise<Record<string, string | null>>;
  comments?: {
    changed(conn: Conn, link: Link, cursor: string): Promise<CommentPage>;
    /** The latest comments (at most 20 each) of records that entered, and a cursor to go on from. */
    of(
      conn: Conn,
      link: Link,
      ids: string[],
    ): Promise<{ comments: SourceComment[]; cursor: string }>;
    create(
      conn: Conn,
      link: Link,
      id: string,
      body: string,
      commentId: string,
    ): Promise<SourceComment>;
    /** `create` honours `commentId`, so a retry can't post twice. */
    idempotent: boolean;
  };
};

/**
 * Why a call failed: key (refused: no retries until replaced), rate (wait
 * for `retryAt`), network (retry with backoff), source (it answered with an
 * error), value (it can never take this value: refused, nothing kept). The
 * message never holds the secret.
 */
export type FailureKind = "key" | "rate" | "network" | "source" | "value";

export class ConnectorError extends Error {
  readonly kind: FailureKind;
  /** When to come back (epoch ms), for a rate limit. */
  readonly retryAt: number | undefined;
  constructor(kind: FailureKind, message: string, retryAt?: number) {
    super(message);
    this.kind = kind;
    this.retryAt = retryAt;
  }
}

/** The engine's: the secret can't be had from dev-hub's own store (none held, or it refused). */
export class KeyUnreadable extends ConnectorError {
  constructor(message: string) {
    super("key", message);
  }
}

/** The engine's: a Custom command's file changed since the person set it (9.2). */
export class CommandChanged extends ConnectorError {
  constructor() {
    super("key", "The command changed since you set it (Settings, Data connectors, Confirm)");
  }
}
