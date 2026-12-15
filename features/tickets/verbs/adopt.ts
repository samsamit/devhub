// The way in for a ticket another feature keeps in step with a tracker
// (docs/specs/linear.md 1): that feature calls tickets.adopt with what the
// tracker says, and tickets makes or updates the tickets, matched by the
// source's own id. tickets never names the feature: it stores the name it is
// given. The user's alone (`agents: false`): a feature calls it from its own
// context, an agent never does.

import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Source, SourceDetail } from "../contract.ts";
import { CONTROL } from "../links.ts";
import { RESTRUCTURE_MAX } from "../restructure.ts";
import type { Adopted, ExternalComment as ExternalCommentRow } from "../store.ts";
import { numberOfKey, threadOf } from "../structure.ts";
import { COMMENT_MAX, type Comment } from "../contract.ts";
import {
  checkMarkdown,
  emit,
  MARKDOWN_MAX,
  projectId,
  projectPath,
  projectStore,
  upserted,
} from "../tickets.ts";
import { title } from "./create.ts";

/** Most items one call takes; a source with more calls again. */
export const ADOPT_MAX = 100;

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((t) => !CONTROL.test(t), "one line, without control characters");

const sourceId = oneLine(200).describe("The source's own id for the item; tickets match on it.");

const Item = z.object({
  sourceId,
  key: oneLine(40)
    .refine((k) => numberOfKey(k) === undefined, "a source's key can't read as a local key (T-12)")
    .describe("The handle the ticket shows and answers to, e.g. ENG-123."),
  url: z
    .string()
    .max(2_000)
    .regex(/^https?:\/\/\S+$/, "an http(s) URL")
    .optional()
    .describe("Where the item opens in the source; left out for a source without web pages."),
  title,
  state: oneLine(100).describe(
    "The ticket's state name. One the project's structure lacks shows as unknown, and open.",
  ),
  fields: z
    .record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.string().nullable())
    .optional()
    .describe(
      "The values of the fields the source owns, by field name (markdown, up to about 30,000 " +
        "characters; null clears one). They are stored as given and show where the project's " +
        "structure has a field of that name that fits; every field named here is the source's.",
    ),
  details: z
    .array(SourceDetail.extend({ label: oneLine(40), value: oneLine(200) }))
    .max(8)
    .optional()
    .describe("Up to 8 label and value pairs to show on the ticket, never edited in dev-hub."),
  ownsComments: z
    .boolean()
    .optional()
    .describe(
      "Whether the ticket's comment thread is the source's (comments come with `comments`).",
    ),
  writes: z
    .array(z.string().regex(/^[a-z][a-z0-9_]*$/))
    .max(50)
    .optional()
    .describe(
      "The source's parts dev-hub may change, each through `<feature>.push`: title, state, " +
        "owned field names, comments. None by default: the source's parts are read-only.",
    ),
  agents: z
    .boolean()
    .optional()
    .describe("Whether agents may change those parts too; false by default."),
});

const ExternalComment = z.object({
  sourceId,
  externalId: oneLine(200).describe("The source's id for the comment; tickets match on it."),
  name: oneLine(100).describe("Who wrote it in the source."),
  at: z.iso.datetime({ offset: true }).describe("When it was written there (ISO 8601)."),
  text: z.string().min(1).describe("Markdown, up to 4,000 characters."),
});

export const adopt = defineVerb({
  name: "tickets.adopt",
  scope: { project: "projectId" },
  risk: "write",
  // A feature's call, made as the user from its own context; no agent's tool.
  agents: false,
  description:
    "For a feature that keeps tickets in step with a tracker; the user's and features' alone. " +
    "Makes or updates one project's tickets from that source: each item is matched by the " +
    "source's own id, takes the project's next number when new, and gets its title, state, " +
    "owned field values and source (the key it shows, its URL, display details); a ticket " +
    "that was detached becomes live again. `detach` marks tickets as no longer in step, with " +
    "a note: they keep their key, sessions and rooms and are edited locally from then on. " +
    "A field an enrichment fills on the ticket (tickets.enrich) is skipped and stays its own. " +
    "It deletes nothing, and an item that reads as before changes and emits nothing. Up to " +
    "100 items a call. Emits tickets.upserted per changed ticket, or one tickets.restructured " +
    "when more than 50 changed. Returns each item's ticket.",
  input: z.object({
    projectId,
    feature: z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/)
      .describe("The calling feature's own name; stored on each ticket as its source."),
    label: oneLine(40).describe("What people call the source, e.g. Linear."),
    items: z.array(Item).max(ADOPT_MAX).optional().describe("The items to make or update."),
    detach: z
      .array(
        z.object({
          sourceId,
          note: oneLine(200).describe("One line saying why, e.g. Deleted in Linear."),
        }),
      )
      .max(ADOPT_MAX)
      .optional()
      .describe("Items whose tickets stop being kept in step; unknown ones are skipped."),
    comments: z
      .array(ExternalComment)
      .max(500)
      .optional()
      .describe(
        "Comments from the source on its items' tickets, matched by their external id: new " +
          "ones are added under the author's name, known ones take the new text. A comment " +
          "for an item with no live ticket here, or a project without a thread, is skipped.",
      ),
  }),
  output: z.object({
    tickets: z
      .array(
        z.object({
          sourceId: z.string().describe("The source's id, as given."),
          ticketId: z.string().describe("The ticket's id."),
          key: z.string().describe("The key the ticket shows."),
          created: z.boolean().describe("Whether this call made the ticket."),
          changed: z.boolean().describe("Whether this call changed (or made) it."),
          source: Source.describe("The ticket's source as stored."),
        }),
      )
      .describe("One per item, in order."),
    detached: z
      .array(
        z.object({
          sourceId: z.string().describe("The source's id, as given."),
          ticketId: z.string().describe("The ticket's id."),
        }),
      )
      .describe("The tickets this call detached; an item with no live ticket is left out."),
  }),
  run: async (input, ctx) => {
    // Checks and awaits first, then every write in one synchronous step (spec 2.3).
    const { store, structure } = await projectStore(ctx, input.projectId);
    await projectPath(ctx, input.projectId);
    const items: Adopted[] = (input.items ?? []).map((item) => {
      // A field an enrichment fills stays its command's: the source's value for it is skipped.
      const filled = new Set(
        store
          .bySourceId(input.projectId, input.feature, item.sourceId)
          ?.enriched?.flatMap((e) => e.fields) ?? [],
      );
      const fields = Object.fromEntries(
        Object.entries(item.fields ?? {}).filter(([name]) => !filled.has(name)),
      );
      for (const [name, value] of Object.entries(fields)) {
        if (value !== null) checkMarkdown(`${item.key}'s ${name}`, value, MARKDOWN_MAX, true);
      }
      return {
        sourceId: item.sourceId,
        title: item.title,
        state: item.state,
        fields: Object.fromEntries(
          Object.entries(fields).map(([name, value]) => [name, value?.trim() ? value : null]),
        ),
        source: {
          feature: input.feature,
          label: input.label,
          key: item.key,
          ...(item.url ? { url: item.url } : {}),
          live: true,
          note: null,
          details: item.details ?? [],
          owns: { fields: Object.keys(fields).toSorted(), comments: item.ownsComments ?? false },
          writes: [...new Set(item.writes ?? [])].toSorted(),
          agents: item.agents ?? false,
        },
      };
    });
    for (const c of input.comments ?? [])
      checkMarkdown(`a comment on ${c.sourceId}`, c.text, COMMENT_MAX);
    const ids = [...items.map((i) => i.sourceId), ...(input.detach ?? []).map((d) => d.sourceId)];
    if (new Set(ids).size !== ids.length) {
      throw new VerbFailure("each source id may appear once in a call");
    }

    const results = items.map((item) => ({
      sourceId: item.sourceId,
      ...store.adopt(input.projectId, input.feature, item),
    }));
    const detached = (input.detach ?? []).flatMap(({ sourceId, note }) => {
      const ticket = store.detach(input.projectId, input.feature, sourceId, note);
      return ticket ? [{ sourceId, ticket }] : [];
    });
    // Comments after the items, so an item that entered in this call takes its comments.
    const commented: { ticketId: string; comment: Comment }[] = [];
    const recounted = new Set<string>();
    if (threadOf(structure)) {
      const bySourceId = new Map<string, ExternalCommentRow[]>();
      for (const { sourceId: id, ...c } of input.comments ?? []) {
        bySourceId.set(id, [...(bySourceId.get(id) ?? []), c]);
      }
      for (const [id, list] of bySourceId) {
        const ticket = store.bySourceId(input.projectId, input.feature, id);
        if (!ticket?.source?.live) continue;
        const { added, changed } = store.adoptComments(ticket.id, list);
        if (changed) recounted.add(ticket.id);
        for (const comment of added) commented.push({ ticketId: ticket.id, comment });
      }
    }
    const changedIds = new Set([
      ...results.filter((r) => r.changed).map((r) => r.ticket.id),
      ...detached.map((d) => d.ticket.id),
      ...recounted,
    ]);
    const changed = [...changedIds].map((id) => store.get(id)!).filter(Boolean);
    for (const { ticketId, comment } of commented) {
      emit(ctx, { type: "tickets.commented", ticketId, projectId: input.projectId, comment });
    }
    if (changed.length > RESTRUCTURE_MAX) {
      emit(ctx, { type: "tickets.restructured", projectId: input.projectId });
    } else {
      for (const ticket of changed) upserted(ctx, ticket);
    }
    return {
      tickets: results.map(({ sourceId, ticket, created, changed }) => ({
        sourceId,
        ticketId: ticket.id,
        key: ticket.key,
        created,
        changed,
        source: ticket.source!,
      })),
      detached: detached.map(({ sourceId, ticket }) => ({ sourceId, ticketId: ticket.id })),
    };
  },
});
