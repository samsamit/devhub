// The badges triggers adds to other features' items: on a session ("Stopped by trigger: X",
// passive in a row, with the time in its tooltip) and on a ticket's page (when a trigger
// acted on it in the last week).

import { openSettings, useItem, type BadgeComponent } from "@dev-hub/core/client";
import { Button } from "@dev-hub/core/ui";
import { ZapIcon } from "lucide-react";
import { agoLabel } from "./apply.ts";
import { triggersStore, useNow } from "./data.ts";
import { sessionMark, ticketMark, useRunsOf } from "./marks.ts";
import { TRIGGERS_SETTINGS } from "./parts.tsx";

const nameOf = (triggerId: string) => triggersStore.getState().items.get(triggerId)?.name;

/**
 * "Stopped by trigger: Done cleanup", a button to the trigger, in a session's header and its
 * row in the Archived view. The sidebar's rows (passive) say nothing: they are for the work.
 */
export const SessionMark: BadgeComponent = ({ id, passive }) => {
  const runs = useRunsOf(passive ? "" : id);
  const now = useNow();
  const mark = sessionMark(runs, id, now);
  const name = useItem(triggersStore, mark?.triggerId ?? "", (t) => t?.name);
  if (!mark || passive) return null;
  const text = `${mark.verb} by trigger${name ? `: ${name}` : ""}`;
  const title = `${text}, ${agoLabel(mark.at, now)}`;
  return (
    <Button
      variant="outline"
      size="xs"
      className="max-w-48 font-normal"
      title={title}
      aria-label={`${text}. Open the trigger`}
      onClick={() => openSettings(TRIGGERS_SETTINGS, mark.triggerId)}
    >
      <ZapIcon aria-hidden />
      <span className="truncate">{text}</span>
    </Button>
  );
};

/** On a ticket's page: a trigger acted on the ticket in the last week. */
export const TicketMark: BadgeComponent = ({ id }) => {
  const runs = useRunsOf(id);
  const now = useNow();
  const run = ticketMark(runs, id, now);
  if (!run) return null;
  const name = nameOf(run.triggerId);
  return (
    <p className="flex items-center gap-1 text-xs text-muted-foreground">
      <ZapIcon className="size-3 shrink-0" aria-hidden />
      <span className="truncate">
        {name ? `Trigger ${name}` : "A trigger"} acted on this ticket {agoLabel(run.at, now)}:{" "}
        {run.actions.map((a) => a.note).join("; ")}
      </span>
    </p>
  );
};
