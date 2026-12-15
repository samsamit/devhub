// A project's field mapping (ticket-integrations.md; connectors.md 6): the
// live test the generic form calls with a draft (the registration's `try`),
// which with `refresh` writes the link's catalogue again, and the way back
// from the last mapping change. The mapping itself is the customisation
// `connectors.mapping`, saved with hub.customise.

import { defineVerb, TryResultSchema, VerbFailure, type TryResult } from "@dev-hub/core";
import { z } from "zod";
import { ConnectorError } from "../engine/kind.ts";
import { createStore } from "../engine/store.ts";
import { TargetGone, type Samples, type Sync } from "../engine/sync.ts";
import { tryMapping, type TicketNow } from "../engine/try.ts";
import { projectId } from "./links.ts";

/** What each failure kind lets the person do (linear.md 5.2). */
const ACTIONS: Record<string, string> = {
  key: "Replace the key, or confirm the command, in Settings, Data connectors.",
  rate: "Try again in a few minutes.",
  network: "Check the connection to the source and read again.",
  source: "Read again; if it persists, check the connection's access in the source.",
  target: "Check the connection's access, or replace its key in Settings, Data connectors.",
  link: "Link it in this project's ticket source settings.",
};

const failure = (kind: string, message: string): TryResult => ({
  error: { kind, message, action: ACTIONS[kind] },
});

/** The catalogue names a mapping document reads. */
const usesOf = (doc: unknown): string[] => {
  const links = (doc as { links?: { from?: unknown }[] } | null)?.links;
  return Array.isArray(links)
    ? links.map((l) => (typeof l?.from === "string" ? l.from : "")).filter(Boolean)
    : [];
};

export const test = (sync: Sync) =>
  defineVerb({
    name: "connectors.test",
    scope: { project: "project" },
    risk: "read",
    description:
      "Tests a mapping for a linked project without saving it: reads up to 5 of the target's " +
      "latest open records the entry rule takes (the source is asked again only after 10 " +
      "minutes or with refresh), and answers with each source value's examples and what it " +
      "feeds (hints), the tickets those records would become under `document` (or the mapping " +
      "in force), the problems it would cause (states the project lacks, choice values that " +
      "aren't options, fields it makes read-only), a suggested first mapping when the project " +
      "set none, and the warning a save would need. With refresh it also writes the link's " +
      "catalogue (the values a mapping may pick) again from those records; a name the mapping " +
      "uses that they no longer hold is kept. A failure (the key refused, a rate limit, no " +
      "network, not linked) is in `error`, not thrown. Changes no ticket.",
    input: z.object({
      project: projectId,
      document: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("A connectors.mapping draft; the mapping in force when left out."),
      refresh: z
        .boolean()
        .optional()
        .describe(
          "Read the source again instead of the cached samples, and the catalogue with it.",
        ),
    }),
    output: TryResultSchema,
    run: async ({ project, document, refresh }, ctx) => {
      const store = createStore(ctx.db);
      const link = store.link(project);
      const row = link && store.connection(link.connectionId);
      if (!link || !row) return failure("link", "This project isn't linked to a ticket source.");
      const kind = sync.kindOf(row.kind);
      const label = sync.labelOf(row);
      const { structure, document: inForce, applied } = await sync.mappingOf(ctx, project);
      // The source unreadable: the answer still says what a save would do, from the board alone.
      let samples: Samples = { records: [], readAt: Date.now(), fallback: false };
      let error: TryResult["error"];
      try {
        samples = await sync.samples(project, refresh === true, usesOf(document ?? inForce));
      } catch (e) {
        if (e instanceof TargetGone) error = failure("target", e.message).error;
        else if (e instanceof ConnectorError) {
          const when =
            e.kind === "rate" && e.retryAt
              ? `; try again after ${new Date(e.retryAt).toISOString().slice(11, 16)} UTC`
              : "";
          error = failure(e.kind === "value" ? "source" : e.kind, `${e.message}${when}`).error;
        } else throw e;
      }
      if (!structure) throw new VerbFailure("the tickets feature can't be asked for the structure");
      const { tickets } = (await ctx.call!("tickets.list", {
        projectId: project,
        category: "all",
      })) as {
        tickets: (TicketNow & { source: { live: boolean; feature: string } | null })[];
      };
      const synced = tickets.filter((t) => t.source?.live && t.source.feature === "connectors");
      const noun = kind.noun ?? { one: "record", many: "records" };
      const result = tryMapping({
        records: samples.records,
        fallback: samples.fallback,
        label,
        noun,
        catalogue: sync.catalogueOf(ctx, project),
        writes: row.writes,
        targetKey: link.targetKey,
        targetStates: store.states(project),
        structure,
        draft: document ?? inForce,
        inForce,
        set: applied.document !== null,
        synced,
        ticketOf: (recordId) => {
          const r = store.record(project, row.id, recordId);
          return r && !r.gone && !r.dropped ? r.ticketId : undefined;
        },
      });
      const n = samples.records.length;
      if (error) return sync.scrub(project, { ...result, error });
      // The board's own text ("now") may hold the secret too, if someone pasted it into a record.
      return sync.scrub(project, {
        ...result,
        summary:
          n === 0
            ? `${link.targetKey} has no open ${noun.one} to read`
            : `Read from ${n} of ${link.targetKey}'s ${noun.many}`,
        readAt: new Date(samples.readAt).toISOString(),
      });
    },
  });

export const undoMapping = (sync: Sync) =>
  defineVerb({
    name: "connectors.undoMapping",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Undoes a project's last connectors.mapping change: puts the mapping in force before it " +
      "back, re-reads the synced tickets under it, and writes back the dev-hub values that " +
      "change replaced in the fields it had made the source's. A ticket that entered since " +
      "keeps the source's value; a value its field no longer accepts is skipped. The undo is " +
      "itself a mapping change, so it can be undone in turn. Refused when there is nothing to " +
      "undo (connectors.links' undo is null). Emits tickets.upserted and connectors.link.",
    input: z.object({ projectId }),
    output: z.object({
      restored: z.number().int().describe("How many dev-hub values were written back."),
      skipped: z
        .number()
        .int()
        .describe("How many couldn't be (the field no longer accepts them)."),
    }),
    run: async ({ projectId: id }) => sync.undoMapping(id),
  });
