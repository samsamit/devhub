// The `ticket` view, the ticket page (spec 8.4, docs/specs/ticket-page.md): a
// fixed tab bar with the "…" menu as its first row, then the active tab's
// panel, the page's one vertical scroller. Overview starts with the header
// (key, title; the state select, the sessions' status, the parts other
// features add at `tickets.header`, Start work and the board) and the source
// line, scrolling with it (T-32); then the page document's sections that show
// for this ticket, in order and in their tones: one per field (markdown shown and
// edited in place; a link as a URL to open or a path to copy, "not found" when
// it doesn't resolve; text and choice on one line; the comment thread); fields
// the page doesn't show fold under "More fields". Work holds the linked
// sessions with every level of subsession, the linked rooms with their
// members, and the parts at `tickets.ticket`. Other features add tabs through
// core's tab outlet (`useTabs("ticket")`), shown while their hook says so.

import {
  errorText,
  nameLabel,
  openItemTab,
  openView,
  shownEntries,
  useBadges,
  useItem,
  useItemState,
  useItemTab,
  useTabs,
  type Entry,
  type ItemTab,
  type PaneId,
  type Tone,
  MentionScopeProvider,
  itemActionsFor,
  useItemActions,
} from "@dev-hub/core/client";
import { pickable } from "@dev-hub/core/client";
import {
  ActionsMenu,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Markdown,
  NativeSelect,
  NativeSelectOption,
  PAGE_COLUMN,
  RowMenus,
  Skeleton,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  cn,
} from "@dev-hub/core/ui";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  LinkIcon,
  PlayIcon,
  SquareKanbanIcon,
  PlusIcon,
  SquareArrowOutUpRightIcon,
  UnlinkIcon,
  UsersIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import type { LinkInfo, Source, Ticket } from "../contract.ts";
import { fieldValue, optionsOf, threadOf, type FieldDef } from "../structure.ts";
import { BoardButton } from "./BoardView.tsx";
import { ticketOption } from "./context.ts";
import { canChange, fillerOf, liveSource, sourceTitle, ticketActions, useTicket } from "./card.tsx";
import { TicketMarks } from "./BoardView.tsx";
import {
  moveTicket,
  projectsStore,
  retryTickets,
  roomsStore,
  sessionsStore,
  setField,
  summariesStore,
  unlinkRoom,
  unlinkSession,
  useLinks,
  useTicketsLoad,
} from "./data.ts";
import { boardView, openDialog } from "./dialogs.tsx";
import { ROOM_STATUS, SessionLine, Subsessions, SummaryMark } from "./status.tsx";
import { FieldFrame, SectionHeader, SECTIONS, Toned } from "./section.tsx";
import { ThreadSection } from "./thread.tsx";
import {
  factsOf,
  partsOf,
  sessionsValue,
  SUMMARY_SUBJECTS,
  tests,
  unreadValue,
  usePageDoc,
  useStructure,
} from "./views.ts";

type Run = (action: Promise<unknown>) => void;

export function TicketView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const id = params.id ?? "";
  const load = useTicketsLoad();
  const ticket = useTicket(id);
  // A view opened at a tab (`tab`, e.g. a link to a ticket's Pull request tab) shows it.
  const tab = params.tab;
  useEffect(() => {
    if (tab) openItemTab("ticket", id, tab);
  }, [id, tab]);
  // Live mentions in its fields and notes resolve in the ticket's own project.
  if (ticket) {
    return (
      <MentionScopeProvider project={ticket.projectId}>
        <TicketPage key={ticket.id} ticket={ticket} pane={pane} />
      </MentionScopeProvider>
    );
  }
  if (load.state === "loading")
    return (
      <div className="p-4">
        <Skeleton className="h-24" />
      </div>
    );
  const failed = load.state === "error";
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{failed ? "Tickets didn't load" : "No such ticket"}</EmptyTitle>
        <EmptyDescription>
          {failed ? load.message : "It was deleted or never existed."}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {failed ? (
          <Button variant="outline" size="sm" onClick={retryTickets}>
            Retry
          </Button>
        ) : (
          <OpenBoard pane={pane} />
        )}
      </EmptyContent>
    </Empty>
  );
}

/**
 * The next step from a ticket that is gone: a project's board, in this pane.
 * The view names only the ticket, so with several projects it asks which.
 */
function OpenBoard({ pane }: { pane: PaneId }) {
  // The whole list, renames and hiding included; a rare, small view.
  const { ids, items } = useItemState(projectsStore);
  const projects = ids.flatMap((id) => {
    const p = items.get(id);
    return p && !p.hidden ? [p] : [];
  });
  const open = (projectId: string) => openView(boardView(projectId), pane);
  if (projects.length === 0) return null;
  const only = projects.length === 1 ? projects[0]! : undefined;
  if (only) {
    return (
      <Button variant="outline" size="sm" onClick={() => open(only.id)}>
        <SquareKanbanIcon />
        Open the board of {only.name}
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm">
          <SquareKanbanIcon />
          Open a board
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {projects.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => open(p.id)}>
            {p.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Where a session opens from the page: beside it. */
const besidePane = (pane: PaneId): PaneId => (pane === "center" ? "right" : "center");

/** The page's own tabs; added tabs take orders after Work (ticket-page.md 5). */
const OVERVIEW = "overview";
const WORK = "work";
/** The outlet for parts other features add to the page's header (the PR chip, the branch). */
export const TICKET_HEADER = "tickets.header";

function TicketPage({ ticket, pane }: { ticket: Ticket; pane: PaneId }) {
  // Other features' entries for a ticket (rooms: Work in a room…).
  const others = useItemActions("ticket");
  const project = useItem(projectsStore, ticket.projectId);
  const [error, setError] = useState<string>();
  const run: Run = (action) => {
    setError(undefined);
    action.catch((e: unknown) => setError(errorText(e)));
  };
  const added = useTabs("ticket");
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());
  const report = useCallback((id: string, on: boolean) => {
    setShown((prev) => {
      if (prev.has(id) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const asked = useItemTab("ticket", ticket.id);
  // A tab that went away (its feature stopped, the PR is gone) gives way to the Overview.
  const active =
    asked === WORK || (asked && added.some((t) => t.id === asked) && shown.has(asked))
      ? asked
      : OVERVIEW;
  const rooms = useShownRooms(ticket.roomIds);
  const work = ticket.sessionIds.length + rooms.length;
  // Every tab opens at its top: the Overview's header shows, not a scroll left by another tab.
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroller.current?.scrollTo?.({ top: 0 });
  }, [active]);
  return (
    <div className="flex size-full min-h-0 flex-col">
      {added.map((tab) => (
        <TabProbe key={tab.id} tab={tab} id={ticket.id} report={report} />
      ))}
      <Tabs
        value={active}
        onValueChange={(tab) => openItemTab("ticket", ticket.id, tab)}
        className="min-h-0 flex-1 gap-0"
      >
        {/* The page's first row, fixed (T-32): the tabs, then the actions menu, reachable
            from every tab. The pane's title already names the ticket. Like the header it
            stands left, as wide as the wide column at most, so its actions don't run to a
            very wide pane's edge; only the tabs' content is centred (T-80). It keeps
            the scroller's gutter, so its right edge is the header's (T-77). */}
        <div data-tab-row className="shrink-0 scrollbar-gutter-stable overflow-hidden border-b">
          <div className="flex max-w-content-wide items-center gap-1 pe-2">
            {/* On a narrow pane the tabs scroll sideways, never down. */}
            <div className="min-w-0 flex-1 overflow-x-auto px-1 no-scrollbar scroll-fade-x">
              <TabsList variant="line" aria-label="Ticket" className="h-9">
                <TabsTrigger value={OVERVIEW} className="flex-none px-2">
                  Overview
                </TabsTrigger>
                <TabsTrigger value={WORK} className="flex-none px-2">
                  Work
                  {work > 0 && <Count n={work} />}
                </TabsTrigger>
                {added
                  .filter((tab) => shown.has(tab.id))
                  .map(({ id, label, Mark }) => (
                    <TabsTrigger key={id} value={id} className="flex-none px-2">
                      {label}
                      {Mark && <Mark id={ticket.id} passive />}
                    </TabsTrigger>
                  ))}
              </TabsList>
            </div>
            <ActionsMenu
              label="Ticket actions"
              actions={() =>
                ticketActions(ticket, {
                  open: false,
                  run,
                  pane: besidePane(pane),
                  customise: true,
                  extra: itemActionsFor(others, ticket.id, ticket),
                })
              }
            />
          </div>
        </div>
        {error && (
          <div role="alert" className="shrink-0 scrollbar-gutter-stable overflow-hidden border-b">
            <p className="max-w-content-wide px-4 py-2 text-sm text-status-danger">{error}</p>
          </div>
        )}
        {/* The page's one vertical scroller (ticket-page.md 2). It always keeps its scrollbar's
            room, so a long and a short tab stand in the same place. */}
        <div
          ref={scroller}
          data-page-scroller
          className="min-h-0 flex-1 scrollbar-gutter-stable overflow-y-auto"
        >
          <TabsContent value={OVERVIEW} className="flex-none">
            {/* The header and the source line scroll with the Overview (T-32). */}
            <TicketHeader ticket={ticket} pane={pane} run={run} projectName={project?.name} />
            {ticket.source && <SourceLine source={ticket.source} />}
            <Overview ticket={ticket} pane={pane} run={run} />
          </TabsContent>
          <TabsContent value={WORK} className="flex-none">
            <div className={cn(PAGE_COLUMN, "flex flex-col gap-8 px-4 py-6")}>
              <SessionsSection ticket={ticket} pane={pane} run={run} />
              <TicketMarks ticketId={ticket.id} />
            </div>
          </TabsContent>
          {added.map(({ id, Panel }) =>
            shown.has(id) ? (
              <TabsContent key={id} value={id} className="flex-none">
                <Panel id={ticket.id} pane={pane} />
              </TabsContent>
            ) : null,
          )}
        </div>
      </Tabs>
    </div>
  );
}

const always = () => true;

/** Asks an added tab whether it shows for this ticket (its hook), and tells the page. */
function TabProbe(props: { tab: ItemTab; id: string; report: (id: string, on: boolean) => void }) {
  const { tab, id, report } = props;
  const on = (tab.useShown ?? always)(id);
  useLayoutEffect(() => {
    report(tab.id, on);
    return () => report(tab.id, false);
  }, [report, tab.id, on]);
  return null;
}

function Count({ n }: { n: number }) {
  return <span className="text-xs text-muted-foreground tabular-nums">{n}</span>;
}

/**
 * The Overview's header (ticket-page.md 4), scrolling with it: the key
 * (opening its source) and the title (pickable as context); then the state,
 * the sessions' status, the parts other features add, Start work and the board.
 */
function TicketHeader(props: {
  ticket: Ticket;
  pane: PaneId;
  run: Run;
  projectName: string | undefined;
}) {
  const { ticket, pane, run, projectName } = props;
  const structure = useStructure(ticket.projectId);
  const summary = useItem(summariesStore, ticket.id);
  const parts = useBadges(TICKET_HEADER);
  const source = liveSource(ticket);
  const [moving, setMoving] = useState(false);
  const url =
    ticket.source?.url && /^https?:\/\//i.test(ticket.source.url) ? ticket.source.url : null;
  return (
    <div className="border-b">
      <div className="flex max-w-content-wide flex-col gap-3 px-4 pt-5 pb-4">
        {/* In pick mode the ticket's heading stands for it (context-picker.md 1). */}
        <div
          className="-mx-1 flex min-w-0 items-baseline gap-2.5 rounded-md px-1"
          {...pickable(ticketOption(ticket))}
        >
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer noopener"
              className="shrink-0 font-mono text-sm text-muted-foreground tabular-nums underline-offset-2 hover:text-foreground hover:underline"
              title={`${sourceTitle(ticket)}\n${url}`}
              aria-label={`${ticket.key} in ${ticket.source!.label}`}
            >
              {ticket.key}
            </a>
          ) : (
            <span
              className="shrink-0 font-mono text-sm text-muted-foreground tabular-nums"
              title={sourceTitle(ticket)}
            >
              {ticket.key}
            </span>
          )}
          <h2 className="min-w-0 flex-1 text-xl font-semibold text-balance wrap-break-word">
            {ticket.title}
          </h2>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <NativeSelect
            size="sm"
            aria-label="State"
            value={ticket.state}
            // A synced ticket's move waits for its source's answer (linear.md 11, Writing).
            disabled={!canChange(ticket, "state") || moving}
            aria-busy={moving}
            title={
              source && !canChange(ticket, "state")
                ? `Its state is ${source.label}'s: change it there`
                : source
                  ? `Moving it changes it in ${source.label} first`
                  : undefined
            }
            onChange={(e) => {
              setMoving(true);
              run(moveTicket(ticket, e.target.value).finally(() => setMoving(false)));
            }}
          >
            {!ticket.stateKnown && (
              <NativeSelectOption value={ticket.state}>
                {nameLabel(ticket.state)} (unknown)
              </NativeSelectOption>
            )}
            {structure.states.map((s) => (
              <NativeSelectOption key={s.name} value={s.name}>
                {nameLabel(s.name)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {moving && source && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Spinner /> Saving in {source.label}…
            </span>
          )}
          <SummaryMark summary={summary} />
          {parts.map((Part, i) => (
            <Part key={i} id={ticket.id} passive={false} />
          ))}
          <div className="ms-auto flex items-center gap-1">
            <Button
              variant="outline"
              size="xs"
              onClick={() =>
                openDialog({ kind: "session", ticketId: ticket.id, pane: besidePane(pane) })
              }
            >
              <PlayIcon />
              Start work
            </Button>
            {projectName && (
              <BoardButton projectId={ticket.projectId} name={projectName} pane={pane} withText />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The Overview tab: the page document's sections, the thread, More fields (ticket-page.md 5). */
function Overview({ ticket, pane, run }: { ticket: Ticket; pane: PaneId; run: Run }) {
  const links = useLinks(ticket);
  const structure = useStructure(ticket.projectId);
  const doc = usePageDoc(ticket.projectId);
  const listens = SUMMARY_SUBJECTS.some((subject) => tests(doc.sections, subject));
  const sessions = useItem(summariesStore, listens ? ticket.id : "", sessionsValue);
  const unread = useItem(summariesStore, listens ? ticket.id : "", unreadValue);
  const shown = useMemo(
    () =>
      shownEntries(
        doc.sections,
        factsOf(ticket, structure, sessions, unread),
        partsOf(structure, "page"),
      ),
    [doc, ticket, structure, sessions, unread],
  );
  const thread = threadOf(structure);
  const partOf = (e: Entry) => (typeof e === "string" ? e : e.part);
  // A thread the page doesn't list shows open at the end: adding it to the structure asked for it.
  const threadAtEnd =
    thread && !doc.sections.some((e) => partOf(e) === `field.${thread.name}`) ? thread : undefined;
  // Every other field the page doesn't show (left out, or hidden by a condition) folds under More fields.
  const more = structure.fields.filter(
    (f) => f !== threadAtEnd && !shown.some((s) => s.part === `field.${f.name}`),
  );
  const section = (field: FieldDef, tone?: Tone) =>
    field.type === "comments" ? (
      field === thread ? (
        <ThreadSection
          key={field.name}
          ticket={ticket}
          field={field}
          title={<Toned tone={tone}>{field.label}</Toned>}
        />
      ) : (
        // A second comments field: a ticket has one thread, the first (spec 2.2).
        <FieldFrame
          key={field.name}
          id={`ticket-${ticket.id}-${field.name}-label`}
          type={field.type}
          title={<Toned tone={tone}>{field.label}</Toned>}
        >
          <p className="text-sm leading-7 text-muted-foreground">
            Not used; the thread is {thread!.label}.
          </p>
        </FieldFrame>
      )
    ) : (
      <FieldSection
        key={field.name}
        ticket={ticket}
        field={field}
        tone={tone}
        link={links && Object.hasOwn(links, field.name) ? links[field.name] : undefined}
      />
    );
  return (
    // Long content under its header, short values as rows (section.tsx).
    <div className={cn(PAGE_COLUMN, "@container px-4 py-6")}>
      <div className={SECTIONS}>
        {shown.map(({ part, tone }) => {
          if (part === "sessions") {
            return <SessionsSection key={part} ticket={ticket} pane={pane} run={run} tone={tone} />;
          }
          const field = structure.fields.find((f) => `field.${f.name}` === part);
          return field ? section(field, tone) : null;
        })}
        {threadAtEnd && section(threadAtEnd)}
        {more.length > 0 && (
          <Collapsible className="flex flex-col gap-4">
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="group -ms-1.5 self-start px-1.5 font-normal text-muted-foreground"
              >
                <ChevronRightIcon className="transition-transform group-aria-expanded:rotate-90" />
                More fields ({more.length})
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className={SECTIONS}>
              {more.map((f) => section(f))}
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </div>
  );
}

/**
 * Where a synced ticket comes from (docs/specs/linear.md 11): the source's
 * name with a link to the item there, its details, and which parts are the
 * source's; for a detached one, that it is no longer kept in step, and why.
 */
function SourceLine({ source }: { source: Source }) {
  const parts = ["title", "state", ...source.owns.fields];
  const owned = parts.join(", ");
  const writable = parts.filter((p) => source.writes.includes(p));
  const fixed = parts.filter((p) => !source.writes.includes(p));
  const live =
    writable.length === 0
      ? `Its ${owned} are ${source.label}'s: change them in ${source.label}. Its other fields are dev-hub's.`
      : `${source.label} keeps its ${owned}. Edits to ${
          fixed.length === 0 ? "them" : `its ${writable.join(", ")}`
        } go to ${source.label} first${
          fixed.length > 0 ? `; its ${fixed.join(", ")} change only in ${source.label}` : ""
        }. Its other fields are dev-hub's.${
          source.agents ? "" : ` Agents can't change it in ${source.label}.`
        }`;
  return (
    <div className="border-b">
      <div className="flex max-w-content-wide flex-col gap-1 px-4 py-3 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className={cn("font-medium", !source.live && "text-status-warning")}>
            {source.live ? source.label : `No longer in ${source.label}`}
          </span>
          {!source.live && source.note && (
            <span className="min-w-0 truncate text-muted-foreground" title={source.note}>
              {source.note}
            </span>
          )}
          {source.url && (
            <Button variant="link" size="sm" className="h-auto px-0" asChild>
              <a href={source.url} target="_blank" rel="noreferrer noopener" title={source.url}>
                Open in {source.label}
                <ExternalLinkIcon />
              </a>
            </Button>
          )}
        </div>
        {source.details.length > 0 && (
          <p className="min-w-0 text-sm wrap-break-word text-muted-foreground">
            {source.details.map((d, i) => (
              <span key={d.label}>
                {i > 0 && " · "}
                {d.label}: <span className="text-foreground">{d.value}</span>
              </span>
            ))}
          </p>
        )}
        <p className="max-w-xl text-xs text-pretty text-muted-foreground">
          {source.live
            ? live
            : `Edited here from now on. If it comes back to ${source.label}, its title, state and owned fields follow ${source.label} again; what was edited here is kept to send or drop.`}
        </p>
      </div>
    </div>
  );
}

// ---- Fields -------------------------------------------------------------------

function FieldSection(props: {
  ticket: Ticket;
  field: FieldDef;
  link: LinkInfo | undefined;
  tone?: Tone;
}) {
  const { ticket, field, link } = props;
  const value = fieldValue(ticket.fields, field.name);
  const owner = liveSource(ticket)?.owns.fields.includes(field.name) ? ticket.source : null;
  const filler = fillerOf(ticket, field.name);
  // A provided field is its feature's alone (provided-fields.md 3).
  const editable = !field.provider && canChange(ticket, field.name);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const id = `ticket-${ticket.id}-${field.name}`;
  const cancel = () => {
    setDraft(null);
    setError(undefined);
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (draft === null) return;
    setBusy(true);
    setError(undefined);
    setField(ticket, field.name, draft.trim() === "" ? null : draft).then(
      () => {
        setBusy(false);
        setDraft(null);
      },
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  const editor = {
    id,
    "aria-labelledby": `${id}-label`,
    autoFocus: true,
    value: draft ?? "",
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
  };
  return (
    <FieldFrame
      id={`${id}-label`}
      type={field.type}
      title={<Toned tone={props.tone}>{field.label}</Toned>}
      actions={
        <>
          {owner && (
            <span
              className="text-xs text-muted-foreground"
              title={
                editable ? `An edit is made in ${owner.label} first` : `Change it in ${owner.label}`
              }
            >
              {owner.label}'s
            </span>
          )}
          {filler && (
            <span
              className="text-xs text-muted-foreground"
              title={`Worked out by ${filler.label}, the command you set`}
            >
              From {filler.label}
            </span>
          )}
          {field.provider && (
            <span
              className="text-xs text-muted-foreground"
              title={`Kept up to date by the ${field.provider} feature while it is on`}
            >
              From {nameLabel(field.provider)}
            </span>
          )}
          {editable && draft === null && (
            // Its text, not its padding, ends where the notes and the content do.
            <Button
              variant="ghost"
              size="xs"
              className="-me-2"
              onClick={() => setDraft(value ?? "")}
            >
              {value ? "Edit" : "Add"}
              <span className="sr-only"> {field.label}</span>
            </Button>
          )}
        </>
      }
    >
      {draft !== null ? (
        <form
          onSubmit={save}
          onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), cancel())}
          className="flex flex-col gap-2"
        >
          {field.type === "markdown" ? (
            <Textarea {...editor} rows={8} className="leading-7 md:text-base" />
          ) : field.type === "choice" ? (
            <NativeSelect {...editor} size="sm" className="self-start">
              <NativeSelectOption value="">(none)</NativeSelectOption>
              {optionsOf(field).map((o) => (
                <NativeSelectOption key={o} value={o}>
                  {o}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            <Input
              {...editor}
              placeholder={
                field.type === "link" ? "https://…, a path in the project, or a plan file" : ""
              }
            />
          )}
          {error && (
            <p role="alert" className="text-sm text-status-danger">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              {busy && <Spinner />}
              {owner ? `Save in ${owner.label}` : "Save"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </form>
      ) : !value ? (
        <p className="text-sm leading-7 text-muted-foreground">Not set.</p>
      ) : field.type === "markdown" ? (
        <Markdown text={value} page reading />
      ) : field.type === "link" ? (
        <LinkValue value={value} info={link} />
      ) : (
        <p className="text-sm leading-7 wrap-break-word">{value}</p>
      )}
    </FieldFrame>
  );
}

function LinkValue({ value, info }: { value: string; info: LinkInfo | undefined }) {
  const [copied, setCopied] = useState(false);
  if (info?.kind === "url" || /^https?:\/\//i.test(value)) {
    return (
      <Button
        variant="link"
        size="sm"
        className="h-auto max-w-full min-w-0 shrink justify-start self-start px-0 text-sm leading-7"
        asChild
      >
        <a href={value} target="_blank" rel="noreferrer noopener" title={value}>
          <span className="truncate">{value}</span>
          <ExternalLinkIcon />
        </a>
      </Button>
    );
  }
  const copy = () =>
    void navigator.clipboard?.writeText(info?.path ?? value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-w-0 items-center gap-2">
        <code
          className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs"
          title={info?.path ?? value}
        >
          {value}
        </code>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={copied ? "Copied" : "Copy the path"}
          title={copied ? "Copied" : "Copy the full path"}
          onClick={copy}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      </div>
      {info && !info.found ? (
        <p className="text-xs text-status-warning">
          Not found at <span className="font-mono break-all">{info.path}</span>
        </p>
      ) : info?.kind === "plan" ? (
        <p className="text-xs text-muted-foreground">A plan file in Claude Code's plans folder.</p>
      ) : null}
    </div>
  );
}

// ---- Sessions -----------------------------------------------------------------

function SessionsSection(props: { ticket: Ticket; pane: PaneId; run: Run; tone?: Tone }) {
  const { ticket, pane, run } = props;
  const to = besidePane(pane);
  const rooms = useShownRooms(ticket.roomIds);
  return (
    <section aria-label="Sessions" className="flex flex-col gap-2">
      <SectionHeader title={<Toned tone={props.tone}>Sessions</Toned>}>
        <Button
          variant="outline"
          size="xs"
          onClick={() => openDialog({ kind: "session", ticketId: ticket.id, pane: to })}
        >
          <PlusIcon />
          New session
        </Button>
        <Button
          variant="outline"
          size="xs"
          onClick={() => openDialog({ kind: "link", ticketId: ticket.id })}
        >
          <LinkIcon />
          Link
        </Button>
      </SectionHeader>
      {ticket.sessionIds.length === 0 && rooms.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No sessions yet. Start one with New session, or link one that's already working.
        </p>
      ) : (
        // The rows' icons line up with the column; their hover goes a little past it.
        <ul className="-mx-1.5 flex flex-col">
          {ticket.sessionIds.map((id) => (
            <LinkedSession key={id} id={id} ticket={ticket} pane={to} other={pane} run={run} />
          ))}
          {rooms.map((id) => (
            <LinkedRoom key={id} id={id} ticket={ticket} pane={to} other={pane} run={run} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The linked rooms the rooms store holds (none while rooms is off: their links
 * stay stored), as one string so the list re-renders only when it changes.
 */
function useShownRooms(roomIds: readonly string[]): string[] {
  const key = useSyncExternalStore(roomsStore.subscribe, () => {
    const { items } = roomsStore.getState();
    return roomIds.filter((id) => items.has(id)).join("\n");
  });
  return key ? key.split("\n") : [];
}

/** A linked room (spec 8.4): a line with its status, opening the room, then its members. */
function LinkedRoom(props: { id: string; ticket: Ticket; pane: PaneId; other: PaneId; run: Run }) {
  const { id, ticket, pane, other, run } = props;
  const room = useItem(roomsStore, id);
  if (!room) return null;
  const status = ROOM_STATUS[room.status];
  const view = { kind: "room", params: { id } };
  return (
    <li>
      <RowMenus
        label={room.title}
        actions={() => [
          {
            type: "item",
            label: "Open the room",
            icon: SquareArrowOutUpRightIcon,
            onSelect: () => openView(view, pane),
          },
          {
            type: "item",
            label: "Unlink from the ticket",
            icon: UnlinkIcon,
            onSelect: () => run(unlinkRoom(ticket, id)),
          },
        ]}
      >
        <Button
          variant="ghost"
          size="sm"
          title={`Room: ${room.title}\n${status.label}. Alt-click opens it in the other pane.`}
          onClick={(e) => openView(view, e.altKey ? other : pane)}
          className="h-7 w-full min-w-0 flex-1 justify-start gap-2 px-1.5 font-normal"
        >
          <UsersIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-start">
            <span className="text-muted-foreground">Room: </span>
            {room.title}
          </span>
          <span className={cn("ms-auto shrink-0 text-xs font-medium", status.tone)}>
            {status.label}
          </span>
        </Button>
      </RowMenus>
      {room.sessionIds.length > 0 ? (
        <ul className="ms-3 flex flex-col border-s ps-1">
          {room.sessionIds.map((member) => (
            <li key={member}>
              <SessionLine id={member} pane={pane} other={other} />
              <Subsessions parent={member} pane={pane} other={other} />
            </li>
          ))}
        </ul>
      ) : (
        room.status === "proposed" && (
          <p className="ms-3 border-s px-3 py-1 text-xs text-muted-foreground">
            Its members start once you OK the room.
          </p>
        )
      )}
    </li>
  );
}

function LinkedSession(props: {
  id: string;
  ticket: Ticket;
  pane: PaneId;
  other: PaneId;
  run: Run;
}) {
  const { id, ticket, pane, other, run } = props;
  const title = useItem(sessionsStore, id, (s) => s?.title ?? "session");
  return (
    <li>
      <RowMenus
        label={title}
        actions={() => [
          {
            type: "item",
            label: "Open",
            icon: SquareArrowOutUpRightIcon,
            onSelect: () => openView({ kind: "session", params: { id } }, pane),
          },
          {
            type: "item",
            label: "Unlink from the ticket",
            icon: UnlinkIcon,
            onSelect: () => run(unlinkSession(ticket, id)),
          },
        ]}
      >
        <SessionLine id={id} pane={pane} other={other} />
      </RowMenus>
      <Subsessions parent={id} pane={pane} other={other} />
    </li>
  );
}
