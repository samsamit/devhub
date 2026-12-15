// Enrichments (docs/specs/enrichment.md): a Custom command the person set,
// asked about one ticket at a time, whose values go into the fields the
// person named, through tickets.enrich. It never makes, closes or moves a
// ticket, and dev-hub computes nothing: the command prints final values.
//
// - When: a round over the project's open tickets (oldest answer first) at
//   the connection's interval, and at once for one ticket when its state
//   changes, one of its sessions ends, or someone presses Refresh.
// - One call at a time per enrichment: every ask waits in its queue, so a
//   Refresh slips in between a round's asks rather than after the round.
// - A refused or changed command stops the enrichment, as it stops a link,
//   until the person confirms or replaces it (sync's reset); any other
//   failure is the ticket's, said on its page, and asked again next round.

import { randomUUID } from "node:crypto";
import { VerbFailure, type HubEvent, type VerbContext } from "@dev-hub/core";
import type { ConnectorsEvent, EnrichedStatus, Enrichment } from "../contract.ts";
import { createEnrichStore, type EnrichmentRow, type EnrichStore } from "./enrich-store.ts";
import { CommandChanged, ConnectorError, KeyUnreadable, type EnrichTicket } from "./kind.ts";
import { createStore } from "./store.ts";
import { BACKOFF_MS, FEATURE, iso, messageOf, type Sync } from "./sync.ts";

/** A ticket as tickets lists it, the parts an enrichment reads. */
type TicketItem = {
  id: string;
  projectId: string;
  key: string;
  number: number;
  title: string;
  state: string;
  category: "open" | "done";
  fields: Record<string, string>;
  sessionIds: string[];
  source: {
    key: string;
    url?: string;
    live: boolean;
    label: string;
    owns: { fields: string[] };
  } | null;
};

type Runtime = {
  nextAt: number;
  failures: number;
  /** A round is under way: the next due one is skipped. */
  round: boolean;
};

/** A session's turn ended: it was working and isn't now. */
const WORKING = new Set(["starting", "running"]);
const ENDED = new Set(["idle", "stopped", "error"]);

export function createEnricher(sync: Sync) {
  const { clock, hub, call, connOf, kindOf, labelOf, publishConnection } = sync.shared;
  const runtimes = new Map<string, Runtime>();
  /** The last status heard per session, to tell when a turn ends. */
  const statuses = new Map<string, string>();
  let timer: unknown;
  let running = false;

  const runtimeOf = (id: string): Runtime => {
    let r = runtimes.get(id);
    if (!r) {
      r = { nextAt: 0, failures: 0, round: false };
      runtimes.set(id, r);
    }
    return r;
  };
  /** Per connection: the work waiting to run its command, one call at a time. */
  const queues = new Map<string, Promise<unknown>>();
  /**
   * Runs after the connection's work before it: its enrichments' asks in every
   * project, and the syncs of the links that follow it (sync's own queue).
   */
  const onConnection = <T>(ctx: VerbContext, connectionId: string, work: () => Promise<T>) => {
    const links = createStore(ctx.db).links(connectionId);
    const inner = links.reduce<() => Promise<T>>(
      (next, l) => () => sync.shared.serial(l.projectId, next),
      work,
    );
    const done = (queues.get(connectionId) ?? Promise.resolve()).then(inner);
    queues.set(
      connectionId,
      done.catch(() => {}),
    );
    return done;
  };
  const emit = (ctx: VerbContext, event: ConnectorsEvent) => ctx.emit(event);
  const storeOf = (ctx: VerbContext) => createEnrichStore(ctx.db);

  /** Its name for people: the connection's. */
  const labelFor = (ctx: VerbContext, e: EnrichmentRow) => {
    const row = createStore(ctx.db).connection(e.connectionId);
    return row ? labelOf(row) : e.connectionId;
  };
  const intervalOf = (ctx: VerbContext, e: EnrichmentRow) => {
    const row = createStore(ctx.db).connection(e.connectionId);
    return row ? kindOf(row.kind).interval(sync.connWith(row, null)) : 5 * 60_000;
  };

  function item(ctx: VerbContext, e: EnrichmentRow): Enrichment {
    const row = createStore(ctx.db).connection(e.connectionId);
    const names = row ? (sync.connectionItem(createStore(ctx.db), row).enriches ?? []) : [];
    const answers = storeOf(ctx)
      .answers(e.id)
      .filter((a) => a.checkedAt !== null);
    const used = new Set(Object.keys(e.fields));
    return {
      id: e.id,
      projectId: e.projectId,
      connectionId: e.connectionId,
      label: labelFor(ctx, e),
      fields: [
        ...names.map((n) => ({ name: n.name, label: n.label, field: e.fields[n.name] ?? null })),
        // A value the command no longer lists, still mapped: shown so it can be seen and dropped.
        ...[...used]
          .filter((n) => !names.some((x) => x.name === n))
          .map((n) => ({ name: n, label: n, field: e.fields[n]! })),
      ],
      intervalMinutes: intervalOf(ctx, e) / 60_000,
      checkedAt: e.checkedAt,
      tickets: answers.length,
      failing: answers.filter((a) => a.error !== null).length,
      error: e.error,
    };
  }

  const items = (ctx: VerbContext, projectId: string) =>
    storeOf(ctx)
      .enrichments(projectId)
      .map((e) => item(ctx, e));

  const publish = (ctx: VerbContext, projectId: string) =>
    emit(ctx, { type: "connectors.enrichments", projectId, enrichments: items(ctx, projectId) });

  function statusesOf(ctx: VerbContext, projectId: string, ticketId: string): EnrichedStatus[] {
    const store = storeOf(ctx);
    return store.enrichments(projectId).map((e) => {
      const a = store.enriched(e.id, ticketId);
      return {
        enrichmentId: e.id,
        label: labelFor(ctx, e),
        checkedAt: a?.checkedAt ?? null,
        error: e.error ?? a?.error ?? null,
      };
    });
  }

  const ticketInput = (t: TicketItem): EnrichTicket => ({
    key: t.key,
    number: t.number,
    title: t.title,
    state: t.state,
    category: t.category,
    fields: t.fields,
    source: t.source ? { key: t.source.key, ...(t.source.url ? { url: t.source.url } : {}) } : null,
  });

  /** The enrichment stops until the person confirms or replaces its command. */
  function stopped(ctx: VerbContext, e: EnrichmentRow, error: ConnectorError) {
    const store = createStore(ctx.db);
    const state =
      error instanceof CommandChanged
        ? "changed"
        : error instanceof KeyUnreadable
          ? "unreadable"
          : "refused";
    if (store.setState(e.connectionId, state, iso(clock.now())))
      publishConnection(ctx, store, e.connectionId);
    storeOf(ctx).setError(e.id, error.message);
    runtimeOf(e.id).nextAt = Infinity;
  }

  /**
   * Asks the command about one ticket and writes its answer, in the
   * connection's turn: the ticket is read then, and a closed one is skipped
   * unless `force` (Refresh). "stop" when the enrichment can't go on (removed,
   * a refused or changed command, a rate limit).
   */
  async function ask(
    id: string,
    ticketId: string,
    force = false,
  ): Promise<"ok" | "failed" | "stop"> {
    if (!running) return "stop";
    const ctx = hub();
    const store = storeOf(ctx);
    // Removed meanwhile (it waited its turn in the queue).
    const now = store.enrichment(id);
    if (!now) return "stop";
    const row = createStore(ctx.db).connection(now.connectionId);
    if (!row) return "stop";
    let ticket: TicketItem;
    try {
      ({ ticket } = await call<{ ticket: TicketItem }>(ctx, "tickets.get", {
        projectId: now.projectId,
        ticketId,
      }));
    } catch {
      // Deleted meanwhile: nothing to ask about.
      store.forgetTicket(ticketId);
      return "ok";
    }
    if (!force && ticket.category !== "open") return "ok";
    let outcome: "ok" | "failed" | "stop" = "ok";
    let error: string | null = null;
    store.asking(now.id, ticket.id, ticket.state);
    try {
      const conn = await connOf(ctx, row);
      const kind = kindOf(row.kind);
      if (!kind.enrich || !kind.enriches?.(conn)) {
        throw new ConnectorError("source", `${labelOf(row)} doesn't answer enrich`);
      }
      const answer = await kind.enrich(conn, ticketInput(ticket));
      // The secret never reaches a field, should the command print it.
      const secret = (await conn.secret())?.reveal();
      const values: Record<string, string | null> = {};
      for (const [name, value] of Object.entries(answer)) {
        values[name] = secret && value !== null ? value.replaceAll(secret, "[secret]") : value;
      }
      // Removed or remapped while the command ran: its answer is dropped, nothing written.
      const after = store.enrichment(id);
      if (!after || JSON.stringify(after.fields) !== JSON.stringify(now.fields)) return "stop";
      const mapped: Record<string, string | null> = {};
      for (const [name, field] of Object.entries(now.fields)) {
        mapped[field] = Object.hasOwn(values, name) ? (values[name] ?? null) : null;
      }
      try {
        await call(ctx, "tickets.enrich", {
          projectId: now.projectId,
          feature: FEATURE,
          owner: now.id,
          label: labelOf(row),
          fields: Object.values(now.fields),
          tickets: [{ ticketId: ticket.id, values: mapped }],
        });
      } catch (failure) {
        throw new ConnectorError("source", `its answer can't be used: ${messageOf(failure)}`);
      }
      if (now.error !== null) store.setError(now.id, null);
      runtimeOf(now.id).failures = 0;
    } catch (failure) {
      if (!store.enrichment(id)) return "stop";
      if (failure instanceof ConnectorError && failure.kind === "key") {
        stopped(ctx, now, failure);
        error = failure.message;
        outcome = "stop";
      } else if (failure instanceof ConnectorError && failure.kind === "rate") {
        const r = runtimeOf(now.id);
        r.nextAt = Math.max(failure.retryAt ?? 0, clock.now() + intervalOf(ctx, now));
        error = `${failure.message}; asked again at ${iso(r.nextAt)}`;
        outcome = "stop";
      } else {
        error = messageOf(failure).slice(0, 300);
        outcome = "failed";
      }
    }
    store.answered(now.id, ticket.id, iso(clock.now()), error);
    emit(ctx, {
      type: "connectors.enriched",
      projectId: now.projectId,
      ticketId: ticket.id,
      statuses: statusesOf(ctx, now.projectId, ticket.id),
    });
    return outcome;
  }

  /** Every open ticket of the project, the one asked longest ago (or never) first. */
  async function round(id: string): Promise<void> {
    const r = runtimeOf(id);
    if (r.round || !running) return;
    r.round = true;
    try {
      const ctx = hub();
      const store = storeOf(ctx);
      const e = store.enrichment(id);
      if (!e) return;
      const { tickets } = await call<{ tickets: TicketItem[] }>(ctx, "tickets.list", {
        projectId: e.projectId,
        category: "open",
      });
      const at = new Map(store.answers(id).map((a) => [a.ticketId, a.checkedAt ?? ""]));
      const ordered = tickets.toSorted((a, b) =>
        (at.get(a.id) ?? "").localeCompare(at.get(b.id) ?? ""),
      );
      let failed = 0;
      for (const ticket of ordered) {
        const outcome = await onConnection(ctx, e.connectionId, () => ask(id, ticket.id));
        if (outcome === "stop") break;
        if (outcome === "failed") failed += 1;
      }
      if (!running || !store.enrichment(id)) return;
      store.setChecked(id, iso(clock.now()));
      // Every ticket failing is most likely the command's doing: it backs off as a poll does.
      if (ordered.length > 0 && failed === ordered.length) {
        r.failures += 1;
        r.nextAt = Math.max(
          r.nextAt,
          clock.now() + BACKOFF_MS[Math.min(r.failures, BACKOFF_MS.length) - 1]!,
        );
      } else if (r.nextAt !== Infinity && r.nextAt <= clock.now() + 1) {
        r.nextAt = clock.now() + intervalOf(ctx, e);
      }
      publish(ctx, e.projectId);
    } catch (error) {
      console.error(`dev-hub: an enrichment's round failed: ${messageOf(error)}`);
      r.nextAt = clock.now() + BACKOFF_MS[0]!;
    } finally {
      r.round = false;
    }
  }

  /** One ticket now, through every enrichment of its project (or the one named). */
  async function askNow(
    projectId: string,
    ticketId: string,
    only?: string,
    force = false,
  ): Promise<void> {
    const ctx = hub();
    const enrichments = storeOf(ctx)
      .enrichments(projectId)
      .filter((e) => !only || e.id === only);
    await Promise.all(
      enrichments.map((e) => onConnection(ctx, e.connectionId, () => ask(e.id, ticketId, force))),
    );
  }

  /** Asked for in the background: a failure is said on the ticket, or logged. */
  const later = (projectId: string, ticketId: string, only?: string) =>
    void askNow(projectId, ticketId, only).catch((error: unknown) =>
      console.error(`dev-hub: an enrichment couldn't ask about a ticket: ${messageOf(error)}`),
    );

  function arm(): void {
    clock.clearTimer(timer);
    timer = undefined;
    if (!running) return;
    const ctx = hub();
    const times = storeOf(ctx)
      .enrichments()
      .map((e) => runtimeOf(e.id).nextAt)
      .filter((t) => t !== Infinity);
    if (times.length === 0) return;
    timer = clock.setTimer(tick, Math.max(Math.min(...times) - clock.now(), 0));
  }

  function tick(): void {
    timer = undefined;
    if (!running) return;
    const now = clock.now();
    for (const e of storeOf(hub()).enrichments()) {
      const r = runtimeOf(e.id);
      if (r.nextAt > now || r.round) continue;
      // Until the round sets its own next time, so the timer doesn't fire again meanwhile.
      r.nextAt = now + intervalOf(hub(), e);
      void round(e.id).finally(arm);
    }
    arm();
  }

  /**
   * The fields given, checked: names the command lists, the project's fields,
   * each field taking one value, none another enrichment (not `self`) fills.
   */
  async function checkFields(
    ctx: VerbContext,
    projectId: string,
    names: { name: string }[],
    fields: Record<string, string | null>,
    self: string | undefined,
  ): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [name, field] of Object.entries(fields)) {
      if (!names.some((n) => n.name === name)) {
        throw new VerbFailure(
          `the command has no value "${name}"; it has ${names.map((n) => n.name).join(", ") || "none"}`,
        );
      }
      if (field !== null) out[name] = field;
    }
    const used = Object.values(out);
    if (new Set(used).size !== used.length)
      throw new VerbFailure("each field may take one value only");
    if (used.length === 0) throw new VerbFailure("name at least one field for its values");
    const { customisations } = await call<{
      customisations: { document: { fields?: { name: string; type: string }[] } }[];
    }>(ctx, "hub.customisations", { project: projectId, feature: "tickets", name: "structure" });
    const structure = customisations[0]?.document.fields ?? [];
    for (const field of used) {
      const f = structure.find((x) => x.name === field);
      if (!f) throw new VerbFailure(`the project has no field "${field}"`);
      if (f.type === "comments") throw new VerbFailure(`${field} is a comment thread`);
    }
    // A field the project's ticket source fills stays the source's.
    const { tickets } = await call<{ tickets: TicketItem[] }>(ctx, "tickets.list", {
      projectId,
      category: "all",
    });
    for (const t of tickets) {
      const source = t.source;
      const owned = source?.live ? used.find((f) => source.owns.fields.includes(f)) : undefined;
      if (owned) throw new VerbFailure(`${owned} is ${source!.label}'s, from its mapping`);
    }
    for (const other of storeOf(ctx).enrichments(projectId)) {
      if (other.id === self) continue;
      const clash = Object.values(other.fields).find((f) => used.includes(f));
      if (clash) {
        throw new VerbFailure(`${clash} is filled by ${labelFor(ctx, other)} already`);
      }
    }
    return out;
  }

  return {
    start(): void {
      running = true;
      for (const e of storeOf(hub()).enrichments()) runtimeOf(e.id).nextAt = 0;
      tick();
    },
    async stop(): Promise<void> {
      running = false;
      clock.clearTimer(timer);
      timer = undefined;
      await Promise.allSettled(queues.values());
      queues.clear();
      runtimes.clear();
      statuses.clear();
    },

    /** A connection's setup or key changed: its enrichments ask again now. */
    reset(connectionId: string): void {
      if (!running) return;
      const ctx = hub();
      for (const e of storeOf(ctx).ofConnection(connectionId)) {
        const r = runtimeOf(e.id);
        r.nextAt = 0;
        r.failures = 0;
        storeOf(ctx).setError(e.id, null);
      }
      tick();
    },

    items,
    statusesOf,
    /** Every ticket of the project an enrichment has answered for, with its statuses. */
    answered(ctx: VerbContext, projectId: string) {
      const store = storeOf(ctx);
      const ids = new Set(
        store.enrichments(projectId).flatMap((e) => store.answers(e.id).map((a) => a.ticketId)),
      );
      return [...ids].map((ticketId) => ({
        ticketId,
        statuses: statusesOf(ctx, projectId, ticketId),
      }));
    },

    /**
     * Makes or replaces the project's enrichment from a connection: which of
     * its values go into which fields. Its first round starts at once.
     */
    async add(
      ctx: VerbContext,
      projectId: string,
      connectionId: string,
      fields: Record<string, string | null>,
    ): Promise<Enrichment> {
      const row = createStore(ctx.db).connection(connectionId);
      if (!row) throw new VerbFailure(`there is no connection ${connectionId}`);
      const names = sync.connectionItem(createStore(ctx.db), row).enriches;
      if (!names) {
        throw new VerbFailure(
          `${row.label} doesn't fill fields: its command's describe doesn't say "enriches"`,
        );
      }
      const store = storeOf(ctx);
      const existing = store.enrichments(projectId).find((e) => e.connectionId === connectionId);
      const mapping = await checkFields(ctx, projectId, names, fields, existing?.id);
      const id = existing?.id ?? `enrich-${randomUUID().slice(0, 8)}`;
      // In the connection's turn, so no ask of the old mapping writes after it.
      await onConnection(ctx, connectionId, async () => {
        // Fields it no longer fills are handed back before the new ones are taken.
        const before = store.enrichment(id);
        const dropped = Object.values(before?.fields ?? {}).filter(
          (f) => !Object.values(mapping).includes(f),
        );
        if (dropped.length > 0) {
          await call(ctx, "tickets.enrich", {
            projectId,
            feature: FEATURE,
            owner: id,
            label: labelOf(row),
            fields: [],
            release: true,
          });
        }
        store.save({ id, projectId, connectionId, fields: mapping }, iso(clock.now()));
      });
      const r = runtimeOf(id);
      r.nextAt = 0;
      r.failures = 0;
      publish(ctx, projectId);
      if (running) tick();
      return item(ctx, store.enrichment(id)!);
    },

    /** Removes it: its fields become ordinary ones, their values kept. */
    async remove(ctx: VerbContext, projectId: string, connectionId: string): Promise<boolean> {
      const store = storeOf(ctx);
      const e = store.enrichments(projectId).find((x) => x.connectionId === connectionId);
      if (!e) return false;
      const label = labelFor(ctx, e);
      // In the connection's turn: an ask under way finishes first, and none after it writes.
      await onConnection(ctx, connectionId, async () => {
        store.remove(e.id);
        runtimes.delete(e.id);
        await call(ctx, "tickets.enrich", {
          projectId,
          feature: FEATURE,
          owner: e.id,
          label,
          fields: [],
          release: true,
        });
      });
      publish(ctx, projectId);
      return true;
    },

    /** Refresh: one ticket asked now, waited for. */
    async refresh(ctx: VerbContext, projectId: string, ticketId: string) {
      const { ticket } = await call<{ ticket: TicketItem }>(ctx, "tickets.get", {
        projectId,
        ticketId,
      });
      if (storeOf(ctx).enrichments(projectId).length === 0) {
        throw new VerbFailure("the project has no enrichment");
      }
      if (!running) throw new VerbFailure("the connectors feature isn't running");
      await askNow(projectId, ticket.id, undefined, true);
      return statusesOf(ctx, projectId, ticket.id);
    },

    /** The core and feature events an enrichment acts on (the manifest's `on`). */
    async heard(event: HubEvent, ctx: VerbContext): Promise<void> {
      if (!running) return;
      const store = storeOf(ctx);
      switch (event.type) {
        case "tickets.upserted": {
          const t = event.ticket as TicketItem;
          if (t.category !== "open") return;
          for (const e of store.enrichments(t.projectId)) {
            // Its state moved since it was last asked about (or it is new): asked now.
            if (store.enriched(e.id, t.id)?.state !== t.state) later(t.projectId, t.id, e.id);
          }
          return;
        }
        case "tickets.removed":
          store.forgetTicket(String(event.id));
          return;
        case "projects.removed":
          for (const e of store.enrichments(String(event.id))) {
            store.remove(e.id);
            runtimes.delete(e.id);
          }
          return;
        case "sessions.upserted": {
          const s = event.session as { id: string; projectId: string; status: string };
          const before = statuses.get(s.id);
          statuses.set(s.id, s.status);
          if (!before || !WORKING.has(before) || !ENDED.has(s.status)) return;
          if (store.enrichments(s.projectId).length === 0) return;
          const { tickets } = await call<{ tickets: TicketItem[] }>(ctx, "tickets.list", {
            projectId: s.projectId,
            category: "open",
          });
          for (const t of tickets.filter((x) => x.sessionIds.includes(s.id))) {
            later(s.projectId, t.id);
          }
          return;
        }
        case "sessions.removed":
          statuses.delete(String(event.id));
          return;
      }
    },
  };
}

export type Enricher = ReturnType<typeof createEnricher>;
export type { EnrichStore };
