// The tickets dialogs, hosted once for the page's lifetime (a background
// component), so the section, the page and the palette open them alike:
// New ticket, Start (tickets.start: in a session or a room), Link (a session or a room, from
// the ticket's Work tab), the ticket picker (a session's Link to ticket…,
// T-38; a room's or a page's, T-43), Rename and Delete.

import {
  closeView,
  errorText,
  layoutStore,
  observable,
  openView,
  shownIn,
  useItem,
  type PaneId,
} from "@dev-hub/core/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  Spinner,
  Textarea,
} from "@dev-hub/core/ui";
import { UsersIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import type { Ticket } from "../contract.ts";
import type { StartAs } from "../customisations.ts";
import {
  createTicket,
  deleteTicket,
  linkPage,
  linkRoom,
  linkSession,
  moveSession,
  projectsStore,
  renameTicket,
  roomsOn,
  roomsStore,
  sessionsStore,
  sessionLink,
  startTicket,
  ticketsStore,
  unlinkSession,
  useLoader,
  useTicketsLoad,
  workLoaded,
} from "./data.ts";
import { useStructure } from "./views.ts";
import { ROOM_STATUS, StatusIcon, SESSION_LABEL } from "./status.tsx";

/** When a link reaches a session's brief (T-63): its system prompt changes only at a launch. */
const BRIEF_NOTE = "The session sees this ticket from its next start.";

export type TicketDialog =
  | { kind: "new"; projectId?: string }
  | { kind: "start"; ticketId: string; as: StartAs; pane: PaneId }
  | { kind: "link"; ticketId: string }
  /** The ticket picker for a session; `error` is a refusal to show as it opens. */
  | { kind: "pick"; sessionId: string; error?: string }
  /** The ticket picker for a room or a page (T-43); `error` as for a session. */
  | { kind: "pickFor"; target: PickTarget; error?: string }
  | { kind: "rename"; ticketId: string }
  | { kind: "delete"; ticketId: string };

const dialog = observable<TicketDialog | null>(null);

export const openDialog = (d: TicketDialog) => dialog.set(d);
export const closeDialog = () => dialog.set(null);

/** The ticket page's view ref. */
export const ticketView = (id: string) => ({ kind: "ticket", params: { id } });

/** A project's board's view ref. */
export const boardView = (projectId: string) => ({
  kind: "tickets.board",
  params: { projectId },
});

export function TicketDialogs() {
  const open = useSyncExternalStore(dialog.subscribe, dialog.get);
  // Switched off, the feature's UI goes: no dialog comes back when it is switched on.
  useEffect(() => () => dialog.set(null), []);
  if (!open) return null;
  // Keyed so each opening starts with a fresh form.
  switch (open.kind) {
    case "new":
      return <NewTicketDialog key="new" projectId={open.projectId} />;
    case "start":
      return (
        <StartDialog
          key={`s-${open.as}-${open.ticketId}`}
          ticketId={open.ticketId}
          as={open.as}
          pane={open.pane}
        />
      );
    case "link":
      return <LinkSessionDialog key={`l-${open.ticketId}`} ticketId={open.ticketId} />;
    case "pick":
      return (
        <PickTicketDialog
          key={`p-${open.sessionId}-${open.error ?? ""}`}
          sessionId={open.sessionId}
          error={open.error}
        />
      );
    case "pickFor":
      return (
        <PickTicketForDialog
          key={`f-${open.target.kind}-${open.target.id}-${open.error ?? ""}`}
          target={open.target}
          error={open.error}
        />
      );
    case "rename":
      return <RenameDialog key={`r-${open.ticketId}`} ticketId={open.ticketId} />;
    case "delete":
      return <DeleteDialog key={`d-${open.ticketId}`} ticketId={open.ticketId} />;
  }
}

/** Runs a dialog's action, showing its refusal in the dialog. */
function useAction(initialError?: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(initialError);
  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    action().then(
      () => {
        setBusy(false);
        closeDialog();
      },
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return { busy, error, run, clear: () => setError(undefined) };
}

const ErrorLine = ({ error }: { error: string | undefined }) =>
  error ? (
    <p role="alert" className="text-sm text-status-danger">
      {error}
    </p>
  ) : null;

function Shell(props: {
  title: string;
  description: string;
  onSubmit: (e: FormEvent) => void;
  submit: string;
  busy: boolean;
  error: string | undefined;
  disabled?: boolean;
  /** Another way on, under the error. */
  instead?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(o) => !o && closeDialog()}>
      <DialogContent>
        <form onSubmit={props.onSubmit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{props.title}</DialogTitle>
            <DialogDescription>{props.description}</DialogDescription>
          </DialogHeader>
          {props.children}
          <ErrorLine error={props.error} />
          {props.instead && <div>{props.instead}</div>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeDialog}>
              Cancel
            </Button>
            <Button type="submit" disabled={props.busy || props.disabled}>
              {props.busy && <Spinner />}
              {props.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NewTicketDialog({ projectId }: { projectId?: string }) {
  useLoader();
  const projects = useSyncExternalStore(projectsStore.subscribe, projectsStore.getState);
  const visible = projects.ids
    .map((id) => projects.items.get(id)!)
    .filter((p) => !p.hidden || p.id === projectId);
  const [project, setProject] = useState(projectId ?? "");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const { busy, error, run } = useAction();
  const chosen = project || visible[0]?.id || "";
  // The project's first markdown field (its description by default), if it has one; never a
  // provided one, which only its feature writes.
  const notes = useStructure(chosen).fields.find((f) => f.type === "markdown" && !f.provider);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!chosen || !title.trim()) return;
    run(async () => {
      const { ticket } = await createTicket(
        chosen,
        title,
        notes && description.trim() ? { [notes.name]: description } : {},
      );
      openView(ticketView(ticket.id));
    });
  };
  return (
    <Shell
      title="New ticket"
      description="A piece of work in one project. It starts in its first state."
      onSubmit={submit}
      submit="Create ticket"
      busy={busy}
      error={error}
      disabled={!chosen || !title.trim()}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="tickets-new-project">Project</FieldLabel>
          <NativeSelect
            id="tickets-new-project"
            value={chosen}
            onChange={(e) => setProject(e.target.value)}
          >
            {visible.map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor="tickets-new-title">Title</FieldLabel>
          <Input
            id="tickets-new-title"
            autoFocus
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        {notes && (
          <Field>
            <FieldLabel htmlFor="tickets-new-description">{notes.label}</FieldLabel>
            <Textarea
              id="tickets-new-description"
              rows={5}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            <FieldDescription>Markdown. Optional; you can add it later.</FieldDescription>
          </Field>
        )}
      </FieldGroup>
    </Shell>
  );
}

/** What the Start dialog says of each kind. */
const START = {
  session: {
    in: "a session",
    description:
      "The session's first message opens with the ticket; yours follows it. It may rewrite the ticket's fields.",
    placeholder: "Start work on this ticket.",
    submit: "Start session",
  },
  room: {
    in: "a room",
    description:
      "The room's goal is the ticket, then your message. It starts with a lead of its own, which adds members as the work needs them.",
    placeholder: "What the room's lead should know beyond the ticket.",
    submit: "Start room",
  },
} as const;

function StartDialog(props: { ticketId: string; as: StartAs; pane: PaneId }) {
  const { ticketId, pane } = props;
  useLoader();
  const ticket = useItem(ticketsStore, ticketId);
  const loaded = useSyncExternalStore(workLoaded.subscribe, workLoaded.get);
  const rooms = useSyncExternalStore(roomsOn.subscribe, roomsOn.get);
  const [as, setAs] = useState(props.as);
  const [message, setMessage] = useState("");
  // The room the ticket had already, when the message typed here wasn't sent to it.
  const [unsent, setUnsent] = useState<string>();
  const { busy, error, run, clear } = useAction();
  if (!ticket) return null;
  const text = START[as];
  const roomsAreOff = as === "room" && loaded && !rooms;
  const openRoom = (id: string) => openView({ kind: "room", params: { id } }, pane);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const { session, room, existing } = await startTicket(ticket, as, message);
      if (room && existing && message.trim()) {
        setUnsent(room.id);
        throw new Error(`${ticket.key} already has an open room, so your message wasn't sent.`);
      }
      if (room) openRoom(room.id);
      else if (session) openView({ kind: "session", params: { id: session.id } }, pane);
    });
  };
  return (
    <Shell
      title={`Start ${ticket.key} in ${text.in}`}
      description={text.description}
      onSubmit={submit}
      submit={text.submit}
      busy={busy}
      error={
        roomsAreOff ? "Rooms is off. Turn it on in Settings → Features to start in a room." : error
      }
      disabled={roomsAreOff || unsent !== undefined}
      // A refused room leads on, with the message kept.
      instead={
        unsent !== undefined ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              closeDialog();
              openRoom(unsent);
            }}
          >
            Open the room
          </Button>
        ) : as === "room" && (roomsAreOff || error) ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              clear();
              setAs("session");
            }}
          >
            Use a session instead
          </Button>
        ) : null
      }
    >
      <Field>
        <FieldLabel htmlFor="tickets-start-message">Your message</FieldLabel>
        <Textarea
          id="tickets-start-message"
          autoFocus
          rows={4}
          placeholder={text.placeholder}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <FieldDescription>Optional.</FieldDescription>
      </Field>
    </Shell>
  );
}

function LinkSessionDialog({ ticketId }: { ticketId: string }) {
  useLoader();
  const ticket = useItem(ticketsStore, ticketId);
  const sessions = useSyncExternalStore(sessionsStore.subscribe, sessionsStore.getState);
  const all = useSyncExternalStore(ticketsStore.subscribe, ticketsStore.getState);
  const rooms = useSyncExternalStore(roomsStore.subscribe, roomsStore.getState);
  const { busy, error, run } = useAction();
  if (!ticket) return null;
  // The project's top-level sessions, running or stopped, newest first.
  const candidates = sessions.ids
    .map((id) => sessions.items.get(id)!)
    .filter((s) => s.projectId === ticket.projectId && s.parentId === null)
    .toReversed();
  // Where each stands, read once per render.
  const links = new Map(candidates.map((s) => [s.id, sessionLink(s.id)] as const));
  // The project's rooms (none while rooms is off), newest first, each with the ticket it is on.
  const roomTicket = new Map(
    [...all.items.values()].flatMap((t) => t.roomIds.map((r) => [r, t] as const)),
  );
  const roomCandidates = rooms.ids
    .map((id) => rooms.items.get(id)!)
    .filter((r) => r.projectId === ticket.projectId)
    .toReversed();
  return (
    <Dialog open onOpenChange={(o) => !o && closeDialog()}>
      <DialogContent className="gap-3 p-0">
        <DialogHeader className="px-4 pt-4">
          <DialogTitle>
            Link a session{roomCandidates.length > 0 && " or a room"} to {ticket.key}
          </DialogTitle>
          <DialogDescription>
            It may rewrite the ticket's fields from its next turn, and a room's members from theirs.
            They see this ticket from their next start. Nothing is sent now.
          </DialogDescription>
        </DialogHeader>
        <Command className="border-t">
          <CommandInput
            placeholder={
              roomCandidates.length > 0 ? "Find a session or a room…" : "Find a session…"
            }
            autoFocus
          />
          <CommandList>
            <CommandEmpty>
              {candidates.length + roomCandidates.length > 0
                ? `No session${roomCandidates.length > 0 ? " or room" : ""} matches.`
                : "No session in this project yet."}
            </CommandEmpty>
            {roomCandidates.length > 0 && (
              <CommandGroup heading="Rooms">
                {roomCandidates.map((r) => {
                  const on = roomTicket.get(r.id);
                  return (
                    <CommandItem
                      key={r.id}
                      value={`room ${r.title} ${r.id}`}
                      disabled={busy || Boolean(on)}
                      onSelect={() => run(() => linkRoom(ticket, r.id))}
                    >
                      <UsersIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1 truncate" title={r.title}>
                        {r.title}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {on
                          ? on.id === ticket.id
                            ? "linked"
                            : `on ${on.key}`
                          : ROOM_STATUS[r.status].label}
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
            <CommandGroup heading={roomCandidates.length > 0 ? "Sessions" : undefined}>
              {candidates.map((s) => {
                const link = links.get(s.id)!;
                const here = link.kind !== "none" && link.ticket.id === ticket.id;
                // A session on another ticket moves here; a room's member only with its room.
                const note = here
                  ? "linked"
                  : link.kind === "direct"
                    ? `on ${link.ticket.key} · Move here`
                    : link.kind === "room"
                      ? `on ${link.ticket.key} with its room`
                      : null;
                return (
                  <CommandItem
                    key={s.id}
                    value={`${s.title} ${s.id}`}
                    disabled={busy || here || link.kind === "room"}
                    onSelect={() =>
                      run(() =>
                        link.kind === "direct"
                          ? moveSession(ticket, s.id)
                          : linkSession(ticket, s.id),
                      )
                    }
                  >
                    <StatusIcon status={s.status} />
                    <span className="sr-only">{SESSION_LABEL[s.status]}:</span>
                    <span className="min-w-0 flex-1 truncate" title={s.title}>
                      {s.title}
                    </span>
                    {note && (
                      <span
                        className="shrink-0 text-xs text-muted-foreground"
                        title={
                          link.kind === "room"
                            ? `A member of the room "${link.room.title}": it moves only with its room.`
                            : undefined
                        }
                      >
                        {note}
                      </span>
                    )}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
        <div className="px-4 pb-4">
          <ErrorLine error={error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The ticket picker for a session (T-38): every ticket of its project,
 * whatever the sidebar's filter shows, open ones first (recently changed
 * first), then done; found by key (a source's and the T- one), title or state.
 * Picking links it, or moves it from the ticket it is on. A room's member is on
 * its room's ticket: the picker says so and lists nothing.
 */
function PickTicketDialog({ sessionId, error: refused }: { sessionId: string; error?: string }) {
  const load = useTicketsLoad();
  const session = useItem(sessionsStore, sessionId);
  // Re-read on every change of the tickets or rooms: the link may change while it is open.
  useSyncExternalStore(ticketsStore.subscribe, ticketsStore.getState);
  useSyncExternalStore(roomsStore.subscribe, roomsStore.getState);
  const { busy, error, run } = useAction(refused);
  const link = sessionLink(sessionId);
  const title = session ? `Link "${session.title}" to a ticket` : "Link to a ticket";
  return (
    <Dialog open onOpenChange={(o) => !o && closeDialog()}>
      <DialogContent className="gap-3 p-0">
        <DialogHeader className="min-w-0 px-4 pt-4 pe-10">
          {/* A long session title wraps, two lines at most: the dialog keeps its width. */}
          <DialogTitle className="line-clamp-2 break-words" title={title}>
            {title}
          </DialogTitle>
          <DialogDescription>
            {link.kind === "direct"
              ? `It's on ${link.ticket.key} now: picking another ticket moves it there. ${BRIEF_NOTE}`
              : link.kind === "room"
                ? `It's on ${link.ticket.key} as a member of the room "${link.room.title}", ` +
                  "so it moves only with its room. Unlink the room from that ticket first to " +
                  "link this session on its own."
                : "It may rewrite the ticket's fields and post to its thread from its next turn. " +
                  `${BRIEF_NOTE} Nothing is sent now.`}
          </DialogDescription>
        </DialogHeader>
        {!session || load.state !== "ready" ? (
          <Waiting load={load} />
        ) : link.kind === "room" ? null : (
          <TicketChoices
            projectId={session.projectId}
            hereId={link.kind === "none" ? null : link.ticket.id}
            busy={busy}
            onPick={(t) =>
              run(() =>
                link.kind === "direct" ? moveSession(t, sessionId) : linkSession(t, sessionId),
              )
            }
          />
        )}
        <div className="flex flex-col gap-2 px-4 pb-4">
          <ErrorLine error={error} />
          {link.kind === "direct" && (
            <DialogFooter>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => run(() => unlinkSession(link.ticket, sessionId))}
              >
                Unlink from {link.ticket.key}
              </Button>
            </DialogFooter>
          )}
          {link.kind === "room" && (
            <DialogFooter>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  closeDialog();
                  openView(ticketView(link.ticket.id));
                }}
              >
                Open {link.ticket.key}
              </Button>
            </DialogFooter>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** What the picker links for a room's or a page's menu (T-43). */
export type PickTarget =
  | { kind: "room"; id: string; projectId: string; title: string }
  | { kind: "page"; id: string; projectId: string; title: string; ticketId: string | null };

/**
 * The ticket picker for a room or a page (T-43): the same list as a
 * session's. A room is linked with tickets.link (its members get the ticket's
 * tools), a page with pages.link, which moves it from the ticket it is on.
 */
function PickTicketForDialog({ target, error: refused }: { target: PickTarget; error?: string }) {
  const load = useTicketsLoad();
  const all = useSyncExternalStore(ticketsStore.subscribe, ticketsStore.getState);
  const { busy, error, run } = useAction(refused);
  const hereId =
    target.kind === "page"
      ? target.ticketId
      : ([...all.items.values()].find((t) => t.roomIds.includes(target.id))?.id ?? null);
  const here = hereId ? all.items.get(hereId) : undefined;
  const title = `Link "${target.title}" to a ticket`;
  return (
    <Dialog open onOpenChange={(o) => !o && closeDialog()}>
      <DialogContent className="gap-3 p-0">
        <DialogHeader className="min-w-0 px-4 pt-4 pe-10">
          <DialogTitle className="line-clamp-2 break-words" title={title}>
            {title}
          </DialogTitle>
          <DialogDescription>
            {target.kind === "room"
              ? "Its members (never the lead) may rewrite the ticket's fields and post to its " +
                "thread from their next turn, and see this ticket from their next start. Nothing " +
                "is sent now."
              : here
                ? `It's on ${here.key} now: picking another ticket moves it there.`
                : "The ticket's Pages tab lists it."}
          </DialogDescription>
        </DialogHeader>
        {load.state !== "ready" ? (
          <Waiting load={load} />
        ) : (
          <TicketChoices
            projectId={target.projectId}
            hereId={hereId}
            busy={busy}
            onPick={(t) =>
              run(() =>
                target.kind === "room"
                  ? linkRoom(t, target.id)
                  : linkPage(target.projectId, target.id, t.id),
              )
            }
          />
        )}
        <div className="flex flex-col gap-2 px-4 pb-4">
          <ErrorLine error={error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Until the tickets are in, a spinner, or why they didn't load. */
function Waiting({ load }: { load: ReturnType<typeof useTicketsLoad> }) {
  return (
    <div className="flex justify-center px-4 pb-4">
      {load.state === "error" ? <ErrorLine error={load.message} /> : <Spinner />}
    </div>
  );
}

/**
 * Every ticket of a project, whatever the sidebar's filter shows, open ones
 * first (recently changed first), then done; found by key (a source's and the
 * T- one), title or state. The one it is on now is marked and not pickable.
 */
function TicketChoices({
  projectId,
  hereId,
  busy,
  onPick,
}: {
  projectId: string;
  hereId: string | null;
  busy: boolean;
  onPick: (ticket: Ticket) => void;
}) {
  const all = useSyncExternalStore(ticketsStore.subscribe, ticketsStore.getState);
  const byRecent = (a: Ticket, b: Ticket) => b.updatedAt.localeCompare(a.updatedAt);
  const tickets = [...all.items.values()].filter((t) => t.projectId === projectId);
  const open = tickets.filter((t) => t.category !== "done").toSorted(byRecent);
  const done = tickets.filter((t) => t.category === "done").toSorted(byRecent);
  const item = (t: Ticket) => {
    const here = t.id === hereId;
    return (
      <CommandItem
        key={t.id}
        value={`${t.key} ${t.title}`}
        keywords={[`T-${t.number}`, t.state]}
        disabled={busy || here}
        onSelect={() => onPick(t)}
      >
        <span data-key className="w-20 shrink-0 truncate font-mono text-xs text-muted-foreground">
          {t.key}
        </span>
        <span className="min-w-0 flex-1 truncate" title={t.title}>
          {t.title}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{here ? "linked" : t.state}</span>
      </CommandItem>
    );
  };
  return (
    <Command className="border-t">
      <CommandInput placeholder="Find a ticket by key, title or state…" autoFocus />
      <CommandList>
        <CommandEmpty>
          {tickets.length > 0 ? "No ticket matches." : "No ticket in this project yet."}
        </CommandEmpty>
        {open.length > 0 && <CommandGroup heading="Open">{open.map(item)}</CommandGroup>}
        {done.length > 0 && <CommandGroup heading="Done">{done.map(item)}</CommandGroup>}
      </CommandList>
    </Command>
  );
}

function RenameDialog({ ticketId }: { ticketId: string }) {
  const ticket = useItem(ticketsStore, ticketId);
  const [title, setTitle] = useState(ticket?.title ?? "");
  const { busy, error, run } = useAction();
  if (!ticket) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (title.trim() && title !== ticket.title) run(() => renameTicket(ticket, title));
    else closeDialog();
  };
  return (
    <Shell
      title={`Rename ${ticket.key}`}
      description="The ticket's title. Its sessions keep their own titles."
      onSubmit={submit}
      submit="Rename"
      busy={busy}
      error={error}
      disabled={!title.trim()}
    >
      <Field>
        <FieldLabel htmlFor="tickets-rename">Title</FieldLabel>
        <Input
          id="tickets-rename"
          autoFocus
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
    </Shell>
  );
}

function DeleteDialog({ ticketId }: { ticketId: string }) {
  const ticket = useItem(ticketsStore, ticketId);
  const { busy, error, run } = useAction();
  if (!ticket) return null;
  const remove = (t: Ticket) =>
    run(async () => {
      await deleteTicket(t);
      const pane = shownIn(layoutStore.getState().views, ticketView(t.id));
      if (pane) closeView(pane, { replace: true });
    });
  return (
    <AlertDialog open onOpenChange={(o) => !o && closeDialog()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Delete {ticket.key} “{ticket.title}”?
          </AlertDialogTitle>
          <AlertDialogDescription>
            The ticket, its fields and its links go. Its sessions keep running and stay in the
            Sessions list. This can't be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ErrorLine error={error} />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(e) => {
              e.preventDefault();
              remove(ticket);
            }}
          >
            {busy && <Spinner />}
            Delete ticket
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
