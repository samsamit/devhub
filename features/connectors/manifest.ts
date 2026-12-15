// Connectors (docs/specs/connectors.md): any ticket source on one engine. A
// project linked to one target of a connection (a Linear team, or what the
// person's own command lists) gets its records as tickets through
// tickets.adopt, kept in step by polling, with write-back where the kind
// takes it. Off by default. `createConnectorsFeature` takes the `fetch`, the
// clock and the kinds: tests and the demo pass fakes, and nothing under test
// reaches a real source.

import { defineFeature, type Clock, type HubEvent } from "@dev-hub/core";
import type { Connector, Fetch } from "./engine/kind.ts";
import { createEnricher } from "./engine/enrich.ts";
import { mappingCustomisation } from "./engine/mapping.ts";
import { createStore, migrations } from "./engine/store.ts";
import { createSync } from "./engine/sync.ts";
import { createKinds } from "./kinds/index.ts";
import { add, connections, edit, kinds, remove, setSecret, targets } from "./verbs/connections.ts";
import {
  addEnrichment,
  enriched,
  enrichments,
  refreshTicket,
  removeEnrichment,
} from "./verbs/enrich.ts";
import { configure, detached, link, links, syncNow, unlink } from "./verbs/links.ts";
import { test, undoMapping } from "./verbs/mapping.ts";
import { drop, push, send, unsent } from "./verbs/push.ts";

export function createConnectorsFeature(
  options: { fetch?: Fetch; clock?: Clock; kinds?: Connector[] } = {},
) {
  const sync = createSync({ ...options, kinds: options.kinds ?? createKinds() });
  const enricher = createEnricher(sync);
  sync.onReset((id) => enricher.reset(id));
  /** The link's catalogue as the mapping's `from` offers it (6.3); before a link, Linear's names. */
  const catalogue = (project: string) => {
    const ctx = sync.running();
    if (!ctx) return [];
    const store = createStore(ctx.db);
    const names = store.link(project)
      ? sync.catalogueOf(ctx, project)
      : sync
          .kinds()
          .flatMap((k) =>
            k.catalogue(
              sync.connWith({ id: "", values: {}, learned: {} }, null),
              { target: "", rule: {}, states: [] },
              [],
            ),
          );
    return names.map((e) => ({ name: e.name, label: e.label }));
  };
  return defineFeature({
    name: "connectors",
    replaces: ["linear"],
    description:
      "Ticket sources: a project linked to one target of a connection gets the target's " +
      "records as tickets, kept in step with the source by polling. A connection is the " +
      "user's configured instance of a kind (linear: a Linear workspace and its key; custom: " +
      "the user's own command); a target is what a project follows in it (a Linear team, or " +
      "what the command lists); a link is one project following one target, with an entry " +
      "rule and an agents switch. A synced ticket shows the source's key (ENG-123) and " +
      "answers to it in every tickets verb; its source names the connection, its URL and " +
      "details. Its title, state and the fields the project's mapping links are the " +
      "source's: tickets.update, tickets.setFields and tickets.comment make an edit of them " +
      "in the source first (through connectors.push) where the kind takes it (`source.writes` " +
      "names them), and the ticket shows the source's answer. The source's last write " +
      "stands: an edit of a part it changed since it was read isn't sent. An edit that " +
      "didn't go out is kept as an unsent edit, listed by connectors.unsent and on the " +
      "ticket page, until it goes out with a sync or the user sends (connectors.send) or " +
      "drops it (connectors.drop); don't repeat it. Agents may make such edits only where " +
      "the user turned the link's agents switch on (`source.agents`); the project's other " +
      "fields stay dev-hub's own. The mapping is the customisation connectors.mapping (by " +
      "default the title, the state by name and the description), whose `from` picks come " +
      "from the link's catalogue: test a draft with connectors.test (refresh reads the " +
      "catalogue again), save it with hub.customise, and undo the last change with " +
      "connectors.undoMapping. A record that entered stays until it leaves the source; " +
      "dev-hub deletes no ticket on its own: one deleted or moved there, or in an unlinked " +
      "project, is detached and kept. Read kinds, connections and links with " +
      "connectors.kinds, connectors.connections and connectors.links, and sync a project now " +
      "with connectors.sync. You can read, sync and test, but setting up a connection (its " +
      "key, a Custom command), linking, changing the rule and unlinking are the user's alone, " +
      "in Settings, Data connectors and the project's settings, Tickets, Ticket source. " +
      "An enrichment is a Custom connection whose command fills some fields of a project's " +
      "tickets (its own links, say), asked about one open ticket at a time on a timer and " +
      "when a ticket's state changes or one of its sessions ends; those fields are read-only " +
      "to everyone else. Read them with connectors.enrichments and a ticket's answers with " +
      "connectors.enriched, and ask about a ticket now with connectors.refreshTicket; adding " +
      "or changing one (connectors.enrich, connectors.unenrich) is the user's alone.",
    summary: "Linear, or your own command, as a project's ticket source, kept in step.",
    requires: ["projects", "tickets"],
    verbs: [
      kinds(sync),
      connections(sync),
      add(sync),
      edit(sync),
      setSecret(sync),
      remove(sync),
      targets(sync),
      link(sync),
      configure(sync),
      unlink(sync),
      links(sync),
      syncNow(sync),
      test(sync),
      undoMapping(sync),
      detached,
      push(sync),
      unsent(sync),
      send(sync),
      drop(sync),
      addEnrichment(enricher),
      removeEnrichment(enricher),
      enrichments(enricher),
      enriched(enricher),
      refreshTicket(enricher),
    ],
    customisations: [mappingCustomisation(catalogue)],
    migrations,
    start: (ctx) => {
      sync.start(ctx);
      enricher.start();
    },
    stop: async () => {
      await enricher.stop();
      await sync.stop();
    },
    on: {
      // The person removed a synced ticket: its record doesn't come back (linear.md 2).
      "tickets.removed": async (event, ctx) => {
        await enricher.heard(event, ctx);
        await sync.ticketRemoved(ctx, String(event.id));
      },
      // An enrichment asks about a ticket whose state moved, or whose session's turn ended.
      "tickets.upserted": (event, ctx) => enricher.heard(event, ctx),
      "sessions.upserted": (event, ctx) => enricher.heard(event, ctx),
      "sessions.removed": (event, ctx) => enricher.heard(event, ctx),
      // A removed project's link is dropped; its tickets are tickets' own (linear.md 8).
      "projects.removed": async (event, ctx) => {
        await enricher.heard(event, ctx);
        await sync.forget(ctx, String(event.id));
      },
      // The mapping, or the project's states or fields, changed: what applies is worked out
      // again, and every synced ticket is re-read when it differs (ticket-integrations.md 9.1).
      "hub.customised": async (event: HubEvent, ctx) => {
        const item = event.customisation as { feature?: string; name?: string; project?: string };
        const ours =
          (item?.feature === "tickets" && item.name === "structure") ||
          (item?.feature === "connectors" && item.name === "mapping");
        if (!ours || !item.project) return;
        if (createStore(ctx.db).link(item.project)) await sync.customised(ctx, item.project);
      },
    },
  });
}

export default createConnectorsFeature();
