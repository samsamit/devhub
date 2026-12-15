// An enrichment's tables (docs/specs/enrichment.md 4, 5): the enrichments a
// project has (a connection and which of its values go into which fields) and
// the last answer per ticket (when, for which state, and why it failed). No
// value the command printed is kept here: those are the ticket's fields.

import type { DatabaseSync } from "@dev-hub/core";

export const enrichMigration = {
  id: "002-enrichments",
  sql: `CREATE TABLE connectors_enrichments (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    fields TEXT NOT NULL,
    error TEXT,
    checked_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (project_id, connection_id)
  );
  CREATE TABLE connectors_enriched (
    enrichment_id TEXT NOT NULL REFERENCES connectors_enrichments(id) ON DELETE CASCADE,
    ticket_id TEXT NOT NULL,
    state TEXT,
    checked_at TEXT,
    error TEXT,
    PRIMARY KEY (enrichment_id, ticket_id)
  );
  CREATE INDEX connectors_enriched_ticket ON connectors_enriched (ticket_id);`,
};

export type EnrichmentRow = {
  id: string;
  projectId: string;
  connectionId: string;
  /** Catalogue name → the project's field it goes into. */
  fields: Record<string, string>;
  /** Why it stopped asking (a refused or changed command); null while it asks. */
  error: string | null;
  /** When its last round ended. */
  checkedAt: string | null;
};

export type EnrichedRow = {
  enrichmentId: string;
  ticketId: string;
  /** The ticket's state when it was last asked about; a change asks again. */
  state: string | null;
  checkedAt: string | null;
  error: string | null;
};

type RawEnrichment = {
  id: string;
  project_id: string;
  connection_id: string;
  fields: string;
  error: string | null;
  checked_at: string | null;
};
type RawEnriched = {
  enrichment_id: string;
  ticket_id: string;
  state: string | null;
  checked_at: string | null;
  error: string | null;
};

const toEnrichment = (r: RawEnrichment): EnrichmentRow => ({
  id: r.id,
  projectId: r.project_id,
  connectionId: r.connection_id,
  fields: JSON.parse(r.fields) as Record<string, string>,
  error: r.error,
  checkedAt: r.checked_at,
});
const toEnriched = (r: RawEnriched): EnrichedRow => ({
  enrichmentId: r.enrichment_id,
  ticketId: r.ticket_id,
  state: r.state,
  checkedAt: r.checked_at,
  error: r.error,
});

export function createEnrichStore(db: DatabaseSync) {
  const all = <T>(sql: string, ...args: (string | null)[]) => db.prepare(sql).all(...args) as T[];
  return {
    enrichments: (projectId?: string) =>
      (projectId === undefined
        ? all<RawEnrichment>("SELECT * FROM connectors_enrichments ORDER BY created_at, id")
        : all<RawEnrichment>(
            "SELECT * FROM connectors_enrichments WHERE project_id = ? ORDER BY created_at, id",
            projectId,
          )
      ).map(toEnrichment),
    enrichment(id: string): EnrichmentRow | undefined {
      return all<RawEnrichment>("SELECT * FROM connectors_enrichments WHERE id = ?", id).map(
        toEnrichment,
      )[0];
    },
    /** The connection's enrichments, any project. */
    ofConnection: (connectionId: string) =>
      all<RawEnrichment>(
        "SELECT * FROM connectors_enrichments WHERE connection_id = ? ORDER BY created_at",
        connectionId,
      ).map(toEnrichment),
    save(e: Pick<EnrichmentRow, "id" | "projectId" | "connectionId" | "fields">, now: string) {
      db.prepare(
        `INSERT INTO connectors_enrichments (id, project_id, connection_id, fields, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET fields = excluded.fields, error = NULL`,
      ).run(e.id, e.projectId, e.connectionId, JSON.stringify(e.fields), now);
    },
    remove: (id: string) => {
      db.prepare("DELETE FROM connectors_enriched WHERE enrichment_id = ?").run(id);
      db.prepare("DELETE FROM connectors_enrichments WHERE id = ?").run(id);
    },
    setError: (id: string, error: string | null) =>
      void db.prepare("UPDATE connectors_enrichments SET error = ? WHERE id = ?").run(error, id),
    setChecked: (id: string, at: string) =>
      void db.prepare("UPDATE connectors_enrichments SET checked_at = ? WHERE id = ?").run(at, id),

    enriched(enrichmentId: string, ticketId: string): EnrichedRow | undefined {
      return all<RawEnriched>(
        "SELECT * FROM connectors_enriched WHERE enrichment_id = ? AND ticket_id = ?",
        enrichmentId,
        ticketId,
      ).map(toEnriched)[0];
    },
    /** Every ticket's last answer for one enrichment. */
    answers: (enrichmentId: string) =>
      all<RawEnriched>(
        "SELECT * FROM connectors_enriched WHERE enrichment_id = ?",
        enrichmentId,
      ).map(toEnriched),
    /** The state a ticket was in when asked about, kept before the answer lands. */
    asking(enrichmentId: string, ticketId: string, state: string) {
      db.prepare(
        `INSERT INTO connectors_enriched (enrichment_id, ticket_id, state) VALUES (?, ?, ?)
         ON CONFLICT DO UPDATE SET state = excluded.state`,
      ).run(enrichmentId, ticketId, state);
    },
    answered(enrichmentId: string, ticketId: string, at: string, error: string | null) {
      db.prepare(
        `INSERT INTO connectors_enriched (enrichment_id, ticket_id, checked_at, error)
         VALUES (?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET checked_at = excluded.checked_at, error = excluded.error`,
      ).run(enrichmentId, ticketId, at, error);
    },
    forgetTicket: (ticketId: string) =>
      void db.prepare("DELETE FROM connectors_enriched WHERE ticket_id = ?").run(ticketId),
  };
}

export type EnrichStore = ReturnType<typeof createEnrichStore>;
