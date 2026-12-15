// Tickets' previews beside core's generic form in Settings (a project's
// settings, Ticket card, Ticket in the sidebar and Ticket page; docs/specs/settings-projects.md,
// section 3): each draws the draft document, unsaved, on the project's own
// tickets, so a rule can be seen holding on one ticket and not on another.
// Display only: nothing in them can be clicked or focused.

import {
  shownEntries,
  useCustomisation,
  useItem,
  type CustomisationPreviewProps,
} from "@dev-hub/core/client";
import {
  cn,
  Label,
  Skeleton,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
} from "@dev-hub/core/ui";
import { useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Ticket } from "../contract.ts";
import { rowFromCard, type CardDoc, type PageDoc } from "../customisations.ts";
import type { Layout } from "@dev-hub/core/client";
import { CARD_BOX, TicketCard, TONE_CLASS } from "./card.tsx";
import { useBoardDoc } from "./board-data.ts";
import { summariesStore, ticketsStore, useTicketsLoad } from "./data.ts";
import { SidebarTicket } from "./row.tsx";
import { factsOf, partsOf, sessionsValue, useCardDoc, useStructure } from "./views.ts";

const SHOWN = 3;
const asList = (value: unknown) => (Array.isArray(value) ? value : []);

/** The project's tickets, open ones first, most recently changed first; null while they load. */
function useProjectTickets(project: string): Ticket[] | null {
  const load = useTicketsLoad();
  const state = useSyncExternalStore(ticketsStore.subscribe, ticketsStore.getState);
  const tickets = useMemo(
    () =>
      [...state.items.values()]
        .filter((t) => t.projectId === project)
        .sort(
          (a, b) =>
            Number(a.category === "done") - Number(b.category === "done") ||
            b.updatedAt.localeCompare(a.updatedAt),
        ),
    [state, project],
  );
  // A failed load shows the example ticket: the preview still draws the draft.
  return load.state === "loading" && tickets.length === 0 ? null : tickets;
}

const Loading = () => <Skeleton className="h-16" aria-label="Loading the project's tickets" />;

/** A made-up ticket while the project has none: the first state, no fields. */
function sample(project: string, state: string): Ticket {
  const now = new Date().toISOString();
  return {
    id: "preview",
    projectId: project,
    number: 1,
    key: "T-1",
    title: "An example ticket",
    state,
    category: "open",
    stateKnown: true,
    createdAt: now,
    updatedAt: now,
    sessionIds: [],
    roomIds: [],
    fields: {},
    commentCount: 0,
    source: null,
  };
}

/** A draft's rows. */
function useLayoutDoc(document: Record<string, unknown>): CardDoc {
  return useMemo<CardDoc>(() => ({ rows: asList(document.rows) as Layout }), [document]);
}

/** The sidebar's width by default, and the range its panel is dragged through. */
const SIDEBAR = { initial: 256, min: 200, max: 400 };

/** The project's latest few tickets (or an example), with a line saying where they show. */
function Latest(props: {
  project: string;
  where: string;
  className: string;
  /** Each ticket's own box (the board's card is one). */
  itemClassName?: string;
  draw: (t: Ticket) => ReactNode;
}) {
  const loaded = useProjectTickets(props.project);
  const structure = useStructure(props.project);
  if (!loaded) return <Loading />;
  const tickets = loaded;
  const shown =
    tickets.length > 0
      ? tickets.slice(0, SHOWN)
      : [sample(props.project, structure.states[0]?.name ?? "todo")];
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-muted-foreground">
        {tickets.length > 0
          ? `This project's ${shown.length === 1 ? `latest ticket, as ${props.where} shows it` : `${shown.length} latest tickets, as ${props.where} shows them`}`
          : "An example ticket: the project has none yet"}
      </p>
      {/* Inert: a preview's cards open nothing and take no focus. */}
      <ul
        inert
        className={cn(
          "flex flex-col gap-0.5 overflow-hidden rounded-md border p-1",
          props.className,
        )}
      >
        {shown.map((t) => (
          <li key={t.id} className={cn("flex min-w-0", props.itemClassName)}>
            {props.draw(t)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The board's cards in a column of the board's width and density, so the preview fits them as the board will. */
export function CardPreview({ project, document }: CustomisationPreviewProps) {
  const doc = useLayoutDoc(document);
  const compact = useBoardDoc(project).density === "compact";
  return (
    <Latest
      project={project}
      where="the board"
      // A narrower pane draws them at its own width, fitted as a narrower board would.
      className={cn(
        "max-w-full rounded-lg bg-background p-2",
        compact ? "w-64 gap-1.5" : "w-72 gap-2",
      )}
      itemClassName={CARD_BOX}
      draw={(t) => <TicketCard ticket={t} doc={doc} compact={compact} />}
    />
  );
}

/**
 * The sidebar's row (T-12), at the sidebar's width, so the preview reads as
 * the rows will. While the project hasn't set its row and the draft is still
 * the default, the sidebar follows the card: the preview draws that, and says so.
 */
export function RowPreview({ project, document }: CustomisationPreviewProps) {
  const draft = useLayoutDoc(document);
  const [width, setWidth] = useState(SIDEBAR.initial);
  const id = useId();
  const row = useCustomisation(project, "tickets", "row");
  const card = useCardDoc(project);
  const following =
    row !== undefined && !row.set && JSON.stringify(document) === JSON.stringify(row.document);
  const doc = useMemo(() => (following ? rowFromCard(card) : draft), [following, card, draft]);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Label htmlFor={id} className="shrink-0 text-xs font-normal text-muted-foreground">
          Sidebar width
        </Label>
        <Slider
          id={id}
          aria-label="Sidebar width"
          min={SIDEBAR.min}
          max={SIDEBAR.max}
          step={4}
          value={[width]}
          onValueChange={([w]) => setWidth(w ?? SIDEBAR.initial)}
          className="min-w-16 flex-1"
        />
        <span className="w-12 shrink-0 text-end text-xs text-muted-foreground tabular-nums">
          {width}px
        </span>
      </div>
      <div style={{ width }} className="max-w-full">
        <Latest
          project={project}
          where="the sidebar"
          className="bg-sidebar"
          draw={(t) => <SidebarTicket ticket={t} doc={doc} />}
        />
      </div>
      {following && (
        <p className="text-xs text-muted-foreground">
          Until you save this, the sidebar follows the ticket card, with the right items of the
          title's row moved under it.
        </p>
      )}
    </div>
  );
}

export function PagePreview(props: CustomisationPreviewProps) {
  const tickets = useProjectTickets(props.project);
  return tickets ? <PageOutline {...props} tickets={tickets} /> : <Loading />;
}

function PageOutline({
  project,
  document,
  tickets,
}: CustomisationPreviewProps & { tickets: Ticket[] }) {
  const structure = useStructure(project);
  const [chosen, setChosen] = useState<string>();
  const ticket =
    tickets.find((t) => t.id === chosen) ??
    tickets[0] ??
    sample(project, structure.states[0]?.name ?? "todo");
  const sessions = useItem(summariesStore, ticket.id, sessionsValue);
  const sections = asList(document.sections) as PageDoc["sections"];
  const label = (part: string) =>
    part === "sessions"
      ? "Sessions"
      : (structure.fields.find((f) => `field.${f.name}` === part)?.label ?? part);
  const shown = shownEntries(
    sections,
    factsOf(ticket, structure, sessions),
    partsOf(structure, "page"),
  );
  const more = structure.fields.filter((f) => !shown.some((s) => s.part === `field.${f.name}`));
  return (
    <div className="flex flex-col gap-2">
      {tickets.length > 0 ? (
        <Select value={ticket.id} onValueChange={setChosen}>
          <SelectTrigger size="sm" aria-label="Preview with ticket" className="w-full min-w-0">
            <SelectValue>
              <span className="min-w-0 truncate" title={`${ticket.key} ${ticket.title}`}>
                {ticket.key} {ticket.title}
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {tickets.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.key} {t.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <p className="text-xs text-muted-foreground">An example ticket: the project has none yet</p>
      )}
      <ol
        aria-label={`The page of ${ticket.key}`}
        className="flex flex-col gap-1 rounded-md border bg-background p-2 text-sm"
      >
        <li className="truncate font-medium" title={ticket.title}>
          {ticket.key} {ticket.title}
        </li>
        {shown.length === 0 && (
          <li className="text-xs text-muted-foreground">No sections show for this ticket.</li>
        )}
        {shown.map((s, i) => (
          <li
            key={`${i}:${s.part}`}
            className={cn("rounded-sm border px-2 py-1 text-xs", s.tone && TONE_CLASS[s.tone])}
          >
            {label(s.part)}
          </li>
        ))}
        {more.length > 0 && (
          <li className="px-2 pt-1 text-xs text-muted-foreground">
            More fields ({more.length}): {more.map((f) => f.label).join(", ")}
          </li>
        )}
      </ol>
    </div>
  );
}
