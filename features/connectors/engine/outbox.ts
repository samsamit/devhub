// The way out (connectors.md 7; linear.md, slice 2): `connectors.push` makes
// one edit of a synced ticket in its source and adopts the source's answer;
// an edit that can't go out is kept as an unsent edit (`connectors_outbox`),
// sent again at the start of each sync while it waits on the network, or by
// the person. The source's last write stands: a part it changed since the
// edit was made is a conflict, kept for Send anyway or Drop.

import { randomUUID } from "node:crypto";
import { VerbFailure, type VerbContext } from "@dev-hub/core";
import type { ConnectorsEvent, Unsent } from "../contract.ts";
import {
  CommandChanged,
  ConnectorError,
  KeyUnreadable,
  type CatalogueEntry,
  type Conn,
  type Connector,
  type Link,
  type SourceComment,
  type SourceRecord,
} from "./kind.ts";
import {
  differingParts,
  resolve,
  DEFAULT_MAPPING,
  slug,
  toChange,
  toItem,
  Unwritable,
  writableParts,
  type AdoptItem,
} from "./mapping.ts";
import {
  createStore,
  partsOf,
  type Applied,
  type Change,
  type ConnectionRow,
  type LinkRow,
  type RecordRow,
  type Store,
  type UnsentRow,
  type UnsentStatus,
  type Values,
  type Writer,
} from "./store.ts";

/** The line an agent's comment opens with in the source (linear.md 7). */
const AGENT_LINES: Record<string, string> = {
  lead: "*Posted by dev-hub's lead.*",
  session: "*Posted by a Claude session in dev-hub.*",
  agent: "*Posted by an agent through dev-hub.*",
  trigger: "*Posted by a dev-hub trigger.*",
};

const iso = (ms: number) => new Date(ms).toISOString();

type Scope = {
  ctx: VerbContext;
  store: Store;
  link: LinkRow;
  row: ConnectionRow;
  kind: Connector;
  conn: Conn;
  label: string;
};

/** What the outbox uses of the engine (sync.ts hands it over). */
export type OutboxDeps = {
  clock: { now: () => number };
  hub: () => VerbContext;
  serial: <T>(projectId: string, work: () => Promise<T>) => Promise<T>;
  call: <T>(ctx: VerbContext, name: string, input: unknown) => Promise<T>;
  emit: (ctx: VerbContext, event: ConnectorsEvent) => void;
  labelOf: (row: ConnectionRow) => string;
  linkOf: (store: Store, link: LinkRow) => Link;
  scopeOf: (ctx: VerbContext, store: Store, link: LinkRow, row: ConnectionRow) => Promise<Scope>;
  apply: (s: Scope, found: readonly SourceRecord[], under?: Applied) => Promise<boolean>;
  publish: (ctx: VerbContext, store: Store, projectId: string) => Promise<void>;
  publishConnection: (ctx: VerbContext, store: Store, id: string) => void;
  catalogueOf: (store: Store, projectId: string) => CatalogueEntry[];
  adoptComments: (
    ctx: VerbContext,
    store: Store,
    projectId: string,
    connectionId: string,
    label: string,
    found: readonly SourceComment[],
  ) => Promise<void>;
};

/** Thrown when an edit didn't go out: it is kept, with its status. */
class KeptEdit extends VerbFailure {
  readonly status: UnsentStatus;
  constructor(message: string, status: UnsentStatus) {
    super(message);
    this.status = status;
  }
}

export function createOutbox(d: OutboxDeps) {
  const unsentItem = (u: UnsentRow): Unsent => ({
    id: u.id,
    projectId: u.projectId,
    ticketId: u.ticketId,
    key: u.key,
    parts: partsOf(u.change),
    change: u.change,
    before: u.before,
    author: { kind: u.author.kind, ...(u.author.title ? { title: u.author.title } : {}) },
    status: u.status,
    reason: u.reason,
    at: u.at,
    triedAt: u.triedAt,
  });

  function publishUnsent(ctx: VerbContext, store: Store, projectId: string, ticketId: string) {
    d.emit(ctx, {
      type: "connectors.unsent",
      projectId,
      ticketId,
      unsent: store.unsent(projectId, ticketId).map(unsentItem),
    });
  }

  const resolvedOf = (store: Store, projectId: string) =>
    store.applied(projectId)?.resolved ??
    resolve(DEFAULT_MAPPING, null, d.catalogueOf(store, projectId));

  /**
   * The re-attach (ticket-integrations.md 9.3): before a detached ticket
   * takes the source's values again, each part edited here while it was
   * detached that the source's value would replace is kept as an unsent edit
   * in conflict. Returns the tickets that kept any.
   */
  async function keepDetachedEdits(
    s: Scope,
    back: readonly { row: RecordRow; item: AdoptItem }[],
  ): Promise<string[]> {
    const kept: string[] = [];
    for (const { row, item } of back) {
      let ticket: { title: string; state: string; fields: Record<string, string> };
      try {
        ({ ticket } = await d.call<{ ticket: typeof ticket }>(s.ctx, "tickets.get", {
          projectId: s.link.projectId,
          ticketId: row.ticketId,
        }));
      } catch (error) {
        // Removed meanwhile: nothing to keep. Anything else stops the re-attach, so nothing
        // edited here is overwritten unkept; the next sync tries again.
        if (error instanceof Error && /there is no ticket/.test(error.message)) continue;
        throw error;
      }
      const local: Values = {
        title: ticket.title,
        state: ticket.state,
        fields: Object.fromEntries(
          Object.keys(item.fields).map((name) => [name, ticket.fields[name] ?? null]),
        ),
      };
      const next: Values = { title: item.title, state: item.state, fields: item.fields };
      const parts = ["title", "state", ...Object.keys(item.fields)];
      const edited = differingParts(parts, local, next).filter(
        (p) => !row.seen || differingParts([p], local, row.seen).length > 0,
      );
      if (edited.length === 0) continue;
      const fields = edited.filter((p) => p !== "title" && p !== "state");
      // Kept once: a re-attach tried again (its adopt failed) replaces what it kept before.
      s.store.supersede(row.ticketId, edited);
      s.store.addUnsent({
        id: randomUUID(),
        projectId: s.link.projectId,
        ticketId: row.ticketId,
        connectionId: row.connectionId,
        recordId: row.recordId,
        key: item.key,
        change: {
          ...(edited.includes("title") ? { title: local.title } : {}),
          ...(edited.includes("state") ? { state: local.state } : {}),
          ...(fields.length > 0
            ? { fields: Object.fromEntries(fields.map((f) => [f, local.fields[f] ?? null])) }
            : {}),
        },
        before: next,
        author: { kind: "person" },
        status: "detached",
        reason: `Edited here while ${item.key} was detached; ${s.label} has its own value now`,
        at: iso(d.clock.now()),
        triedAt: null,
      });
      kept.push(row.ticketId);
    }
    return kept;
  }

  /** The words a kept edit is refused with: it was kept, and what happens next. */
  function keptMessage(u: UnsentRow, label: string, status: UnsentStatus, reason: string) {
    const what = `${u.key}'s ${partsOf(u.change).join(", ")}`;
    switch (status) {
      case "waiting":
        return (
          `${what} didn't go to ${label} (${reason}). It is kept as an unsent edit and goes ` +
          `out with the next sync that reaches ${label}; the ticket page shows it, and the ` +
          "person can drop it. Don't repeat the edit."
        );
      case "refused":
        return (
          `${label} refused ${what}: ${reason}. It is kept as an unsent edit for the person ` +
          "to send again or drop; don't repeat the edit."
        );
      case "detached":
        return (
          `${what} was edited here while it was detached, and ${label} has its own value now. ` +
          "It is kept as an unsent edit for the person to send anyway or drop."
        );
      case "conflict":
        return (
          `${what} changed in ${label} since it was read (${reason}), so this edit wasn't ` +
          `sent and the ticket now shows ${label}'s. It is kept as an unsent edit for the ` +
          "person to send anyway or drop; read the ticket again before writing."
        );
    }
  }

  /** A failure to send, as an unsent edit's status: the network waits, a refusal waits for the person. */
  const statusOf = (error: ConnectorError): UnsentStatus =>
    error.kind === "network" || error.kind === "rate" || error instanceof KeyUnreadable
      ? "waiting"
      : "refused";

  /** A write that met a network error is sent once more, where repeating it is safe. */
  async function twice<T>(work: () => Promise<T>, safe = true): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (safe && error instanceof ConnectorError && error.kind === "network") return work();
      throw error;
    }
  }

  /**
   * Sends one edit, in the link's turn (7.2): reads the record, compares the
   * parts it changes with what the ticket showed (unless `force`), writes
   * only what differs, and adopts the source's answer. When it doesn't go
   * out it is kept (`stored`: already in the outbox) and KeptEdit is thrown;
   * when it does, a kept one leaves the outbox.
   */
  async function sendEdit(
    ctx: VerbContext,
    store: Store,
    u: UnsentRow,
    options: { stored: boolean; force: boolean },
  ): Promise<{ comment?: { externalId: string; text: string } }> {
    const link = store.link(u.projectId);
    const row = link && store.connection(link.connectionId);
    const label = row ? d.labelOf(row) : "the source";
    /** `theirs`: for a conflict, the source's values now, which a Send anyway would replace. */
    const keep = (status: UnsentStatus, reason: string, theirs?: Values): never => {
      const at = iso(d.clock.now());
      if (options.stored) store.setUnsent(u.id, status, reason, at, theirs);
      else store.addUnsent({ ...u, before: theirs ?? u.before, status, reason, triedAt: at });
      publishUnsent(ctx, store, u.projectId, u.ticketId);
      void d.publish(ctx, store, u.projectId);
      throw new KeptEdit(keptMessage(u, label, status, reason), status);
    };
    const record = store.record(u.projectId, u.connectionId, u.recordId);
    if (
      !link ||
      !row ||
      link.connectionId !== u.connectionId ||
      !record ||
      record.gone ||
      record.dropped
    ) {
      // A kept edit stays as it is: it goes out once the ticket is back in step, or is dropped.
      const why =
        !link || !row || link.connectionId !== u.connectionId
          ? "the project isn't linked to it"
          : `${u.key} is detached`;
      if (options.stored) {
        throw new VerbFailure(
          `${why}, so the edit can't go to ${label} now; it stays kept and goes out once ` +
            `${u.key} is back in step, or drop it`,
        );
      }
      return keep("refused", `${why} to ${label}`);
    }
    const resolved = resolvedOf(store, u.projectId);
    const parts = partsOf(u.change);
    try {
      const s = await d.scopeOf(ctx, store, link, row);
      const k = d.linkOf(store, link);
      const [found] = (await s.kind.get(s.conn, k, [u.recordId])).records;
      if (!found || found.gone) {
        return keep("refused", `${label} no longer has ${u.key} in ${link.targetKey}`);
      }
      const states = store.states(u.projectId);
      const known = states.find((x) => x.name === found.state.name);
      const sourceId = `${row.id}:${found.id}`;
      const now = toItem(
        found,
        sourceId,
        known?.slug ?? slug(found.state.name),
        resolved,
        label,
        link.targetKey,
      );
      if (!options.force) {
        // A part the source already holds as this edit wants (its earlier answer was lost) is no conflict.
        const wants: Values = {
          title: u.change.title ?? now.title,
          state: u.change.state ?? now.state,
          fields: { ...now.fields, ...u.change.fields },
        };
        const changed = differingParts(parts, now, u.before).filter(
          (p) => differingParts([p], now, wants).length > 0,
        );
        if (changed.length > 0) {
          await d.apply(s, [found]);
          return keep("conflict", `${label} changed its ${changed.join(", ")} too`, now);
        }
      }
      let answer = found;
      let comment: { externalId: string; text: string } | undefined;
      const { comment: text, ...rest } = u.change;
      // Only what the source doesn't already hold.
      const wanted: Change = {
        ...(rest.title !== undefined && rest.title.trim() !== now.title.trim()
          ? { title: rest.title }
          : {}),
        ...(rest.state !== undefined && rest.state !== now.state ? { state: rest.state } : {}),
      };
      const fields = Object.entries(rest.fields ?? {}).filter(
        ([name, value]) =>
          differingParts([name], { ...now, fields: { [name]: value } }, now).length > 0,
      );
      if (fields.length > 0) wanted.fields = Object.fromEntries(fields);
      const change = toChange(resolved, states, wanted, label);
      if (change.title !== undefined || change.state !== undefined || change.values) {
        if (!s.kind.push) return keep("refused", `${label} takes no edits from dev-hub`);
        const push = s.kind.push.bind(s.kind);
        answer = await twice(() => push(s.conn, k, found.id, change));
      }
      if (text !== undefined) {
        const comments = s.kind.comments;
        if (!comments) return keep("refused", `${label} takes no comments from dev-hub`);
        let made: SourceComment;
        try {
          // dev-hub's id for it: a repeat can't post it twice where the kind honours it.
          made = await twice(
            () => comments.create(s.conn, k, found.id, text, u.id),
            comments.idempotent,
          );
        } catch (error) {
          if (!comments.idempotent && error instanceof ConnectorError && error.kind === "network")
            return keep("waiting", "it may have been posted; check before sending again");
          throw error;
        }
        comment = { externalId: made.id, text: made.body };
        // Sent from the outbox: nobody stores it here but the comment's own adoption.
        if (options.stored) await d.adoptComments(ctx, store, u.projectId, row.id, label, [made]);
      }
      await d.apply(s, [answer]);
      if (options.stored && store.dropUnsent(u.id)) {
        publishUnsent(ctx, store, u.projectId, u.ticketId);
        await d.publish(ctx, store, u.projectId);
      }
      return comment ? { comment } : {};
    } catch (error) {
      if (error instanceof KeptEdit) throw error;
      // Can never go out as it is (the mapping changed meanwhile): the person drops it.
      if (error instanceof Unwritable) return keep("refused", error.message);
      if (!(error instanceof ConnectorError)) throw error;
      // A value the source can never take: refused, and kept only when it already was.
      if (error.kind === "value") {
        if (!options.stored) throw new VerbFailure(error.message);
        return keep("refused", error.message);
      }
      if (error.kind === "key" && !(error instanceof KeyUnreadable)) {
        const state = error instanceof CommandChanged ? "changed" : "refused";
        if (store.setState(row.id, state, iso(d.clock.now())))
          d.publishConnection(ctx, store, row.id);
      }
      return keep(statusOf(error), error.message);
    }
  }

  /**
   * At the start of a sync: the edits waiting on the network go out, oldest
   * first. The first that still can't stops the rest (the source isn't
   * there); one that conflicts or is refused waits for the person.
   */
  async function flush(ctx: VerbContext, store: Store, projectId: string): Promise<void> {
    for (const u of store.unsent(projectId).filter((x) => x.status === "waiting")) {
      if (store.record(projectId, u.connectionId, u.recordId)?.gone) continue;
      try {
        await sendEdit(ctx, store, u, { stored: true, force: false });
      } catch (error) {
        if (error instanceof KeptEdit && error.status === "waiting") return;
        if (!(error instanceof KeptEdit)) throw error;
      }
    }
  }

  return {
    keepDetachedEdits,
    publishUnsent,
    flush,

    /**
     * connectors.push: one edit of a synced ticket, made in its source in the
     * link's turn. Refuses, keeping nothing, what can never go out (an agent
     * while the switch is off, a part dev-hub can't write, a value the source
     * can't take); keeps what didn't go out now and says so.
     */
    async push(input: {
      projectId: string;
      ticketId: string;
      change: Change;
      before: Values;
      author: Writer;
    }): Promise<{ comment?: { externalId: string; text: string } }> {
      const ctx = d.hub();
      const store = createStore(ctx.db);
      const link = store.link(input.projectId);
      const row = link && store.connection(link.connectionId);
      const record = store.recordOfTicket(input.projectId, input.ticketId);
      const label = row ? d.labelOf(row) : record ? "its source" : "a source";
      if (!link || !row) {
        throw new VerbFailure(
          `project ${input.projectId} isn't linked to ${label}; link it again to change ` +
            "its synced tickets' source parts",
        );
      }
      if (!record || record.gone || record.dropped || record.connectionId !== row.id) {
        throw new VerbFailure(`that ticket isn't kept in step with ${label}`);
      }
      if (input.author.kind !== "person" && !link.agentsWrite) {
        throw new VerbFailure(
          `${record.key}'s title, state, description and comments are ${label}'s, and ` +
            `agents may not change them in ${label} on this project (the person's switch in ` +
            "its ticket source settings). The project's other fields are open to you: write " +
            "what you have to hand on there.",
        );
      }
      const applied = store.applied(input.projectId);
      const resolved = resolvedOf(store, input.projectId);
      const writable = [
        ...writableParts(resolved, row.writes),
        ...(applied?.writes?.thread && row.writes.includes("comments") ? ["comments"] : []),
      ];
      const parts = partsOf(input.change);
      const readOnly = parts.filter((p) => !writable.includes(p));
      if (readOnly.length > 0) {
        throw new VerbFailure(
          `dev-hub can't write ${record.key}'s ${readOnly.join(", ")} to ${label}; ` +
            `change ${readOnly.length === 1 ? "it" : "them"} in ${label}`,
        );
      }
      try {
        // Checked now: a value the source can never take isn't kept.
        toChange(resolved, store.states(input.projectId), input.change, label);
      } catch (error) {
        if (error instanceof Unwritable) throw new VerbFailure(error.message);
        throw error;
      }
      const line = AGENT_LINES[input.author.kind];
      const change: Change =
        input.change.comment !== undefined && line
          ? { ...input.change, comment: `${line}\n\n${input.change.comment}` }
          : input.change;
      const u: UnsentRow = {
        id: randomUUID(),
        projectId: input.projectId,
        ticketId: input.ticketId,
        connectionId: row.id,
        recordId: record.recordId,
        key: record.key,
        change,
        before: input.before,
        author: input.author,
        status: "waiting",
        reason: "",
        at: iso(d.clock.now()),
        triedAt: null,
      };
      return d.serial(input.projectId, async () => {
        // A newer edit of a part replaces an unsent one's value for it.
        if (
          store.supersede(
            input.ticketId,
            parts.filter((p) => p !== "comments"),
          )
        ) {
          publishUnsent(ctx, store, input.projectId, input.ticketId);
          await d.publish(ctx, store, input.projectId);
        }
        return sendEdit(ctx, store, u, { stored: false, force: false });
      });
    },

    /** connectors.unsent: a project's (or one ticket's) unsent edits, oldest first. */
    unsent(ctx: VerbContext, projectId: string, ticketId?: string): Unsent[] {
      return createStore(ctx.db).unsent(projectId, ticketId).map(unsentItem);
    },

    /** connectors.send: one unsent edit now; a conflict goes without the compare. */
    async sendUnsent(projectId: string, id: string): Promise<void> {
      const ctx = d.hub();
      const store = createStore(ctx.db);
      const u = store.unsentOne(id);
      if (!u || u.projectId !== projectId) {
        throw new VerbFailure(`there is no unsent edit ${id} in project ${projectId}`);
      }
      await d.serial(projectId, async () => {
        const now = store.unsentOne(id);
        if (!now) throw new VerbFailure("that edit went out or was dropped meanwhile");
        await sendEdit(ctx, store, now, { stored: true, force: now.status === "conflict" });
      });
    },

    /** connectors.drop: an unsent edit is dropped; returns whether there was one. */
    async dropUnsent(ctx: VerbContext, projectId: string, id: string): Promise<boolean> {
      const store = createStore(ctx.db);
      const u = store.unsentOne(id);
      if (!u || u.projectId !== projectId) return false;
      // In the link's turn: never beside a Send of the same edit.
      const dropped = await d.serial(projectId, async () => store.dropUnsent(id));
      if (!dropped) return false;
      publishUnsent(ctx, store, projectId, u.ticketId);
      await d.publish(ctx, store, projectId);
      return true;
    },
  };
}
