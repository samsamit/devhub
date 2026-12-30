// The `rooms.new` view: the user's own room in one click. Project, title,
// goal and, optionally, its first members (each a library role under a name);
// the room always comes with its own lead, which adds members later. It calls
// rooms.create, and the pane shows the room. The last members per project are remembered in
// localStorage, standing in for saved crews (spec, answer 7).

import { callVerb, errorText, openView, type PaneId } from "@dev-hub/core/client";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  Skeleton,
  Spinner,
  Textarea,
} from "@dev-hub/core/ui";
import { PlusIcon, XIcon } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { RESERVED_NAMES, type Role, type Room } from "../contract.ts";
import { useRoster } from "./data.ts";

type Draft = { name: string; role: string; part?: string };
type Project = { id: string; name: string };

const LAST_PROJECT = "dev-hub.rooms.lastProject";
const lastMembersKey = (projectId: string) => `dev-hub.rooms.lastMembers.${projectId}`;

function read<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or full storage: the form just won't remember.
  }
}

/** A member name from a role (`dev-hub:builder` → `builder`), unique among `taken`. */
export function nameFor(role: string, taken: readonly string[]): string {
  const base =
    (role.split(":").at(-1) ?? role)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "member";
  const safe = RESERVED_NAMES.includes(base) ? `${base}-1` : base;
  if (!taken.includes(safe)) return safe;
  for (let n = 2; ; n++) if (!taken.includes(`${safe}-${n}`)) return `${safe}-${n}`;
}

/** The members remembered for a project, keeping only roles still on the roster. */
export function rememberedMembers(saved: Draft[] | undefined, roles: readonly Role[]): Draft[] {
  const names = new Set(roles.map((r) => r.name));
  return (saved ?? []).filter((m) => names.has(m.role));
}

function useProjects() {
  const [projects, setProjects] = useState<Project[] | undefined>();
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    callVerb<{ projects: Project[] }>("projects.list").then(
      ({ projects: list }) => setProjects(list),
      (err: unknown) => setError(errorText(err)),
    );
  }, [tick]);
  const retry = () => {
    setError(undefined);
    setTick((t) => t + 1);
  };
  return { projects, error, retry };
}

/**
 * The projects a room may add the lead in: those the lead sees (its room lead
 * works only there, docs/specs/room-lead.md); none with the lead off.
 */
function useLeadProjects(): readonly string[] {
  const [ids, setIds] = useState<readonly string[]>([]);
  useEffect(() => {
    callVerb<{ projectIds: string[] }>("lead.visible").then(
      ({ projectIds }) => setIds(projectIds),
      () => setIds([]),
    );
  }, []);
  return ids;
}

/** The ticket a room is for (New room with members…): its key, title and brief (tickets.get). */
type ForTicket = { key: string; title: string; brief: string };

function useTicket(projectId: string | undefined, ticketId: string | undefined) {
  const [ticket, setTicket] = useState<ForTicket | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!projectId || !ticketId) return;
    let live = true;
    callVerb<{ ticket: { key: string; title: string }; brief: string }>("tickets.get", {
      projectId,
      ticketId,
    }).then(
      (out) =>
        live && setTicket({ key: out.ticket.key, title: out.ticket.title, brief: out.brief }),
      (err: unknown) => live && setError(errorText(err)),
    );
    return () => {
      live = false;
    };
  }, [projectId, ticketId]);
  return { ticket, error };
}

export function NewRoomView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const { projects, error: projectsError, retry: retryProjects } = useProjects();
  const [picked, setPicked] = useState(params.projectId ?? read<string>(LAST_PROJECT) ?? "");
  const projectId =
    projects?.find((p) => p.id === picked)?.id ?? projects?.[0]?.id ?? (projects ? "" : picked);
  const { roles, error: rosterError, retry: retryRoster } = useRoster(projectId || undefined);
  const leadReady = useLeadProjects().includes(projectId);
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  // For a ticket: the room works in its project, its title and brief start the form.
  const forTicket = params.ticketId && params.projectId ? params.ticketId : undefined;
  const { ticket, error: ticketError } = useTicket(params.projectId, forTicket);
  useEffect(() => {
    if (!ticket) return;
    setTitle((t) => t || ticket.title);
    setGoal((g) => g || `${ticket.brief}\n\n`);
  }, [ticket]);
  const [members, setMembers] = useState<Draft[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  // The last members used in this project, once its roles are known.
  useEffect(() => {
    if (!roles) return;
    const saved = rememberedMembers(read<Draft[]>(lastMembersKey(projectId)), roles);
    setMembers(
      saved.length > 0
        ? saved
        : roles[0]
          ? [{ name: nameFor(roles[0].name, []), role: roles[0].name }]
          : [],
    );
  }, [roles, projectId]);

  if (projectsError) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Projects didn't load</EmptyTitle>
          <EmptyDescription>{projectsError}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={retryProjects}>
            Retry
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  if (projects && projects.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No projects yet</EmptyTitle>
          <EmptyDescription>A room works in one project. Add a project first.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const list = members ?? [];
  const usable = (roles ?? []).filter((r) => r.problems.length === 0);
  const setMember = (i: number, patch: Partial<Draft>) =>
    setMembers(list.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const addMember = () => {
    const role = usable[0];
    if (!role) return;
    setMembers([
      ...list,
      {
        name: nameFor(
          role.name,
          list.map((m) => m.name),
        ),
        role: role.name,
      },
    ]);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const { room } = await callVerb<{ room: Room }>("rooms.create", {
        projectId,
        title: title.trim(),
        goal: goal.trim(),
        members: list.map((m) => ({
          name: m.name,
          role: m.role,
          ...(m.part?.trim() ? { part: m.part.trim() } : {}),
        })),
        ...(forTicket ? { ticketId: forTicket } : {}),
      });
      write(LAST_PROJECT, projectId);
      write(
        lastMembersKey(projectId),
        list.map((m) => ({ name: m.name, role: m.role })),
      );
      openView({ kind: "room", params: { id: room.id } }, pane);
    } catch (err) {
      setBusy(false);
      setError(errorText(err));
    }
  };

  const ready = projectId && leadReady && title.trim() && goal.trim() && !busy;
  return (
    // The view's one scroller spans the pane, so its scrollbar sits at the pane's edge (T-36).
    <div className="h-full overflow-y-auto">
      <form
        onSubmit={(e) => void submit(e)}
        className="mx-auto flex w-full max-w-content flex-col gap-6 p-6"
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-medium">New room</h2>
          <p className="text-sm text-muted-foreground">
            The room starts at once with a lead of its own, which adds and removes members as the
            work needs them. Members are library roles, each its own session in the project.
          </p>
          {forTicket && (
            <p
              className="truncate text-sm"
              title={ticket ? `${ticket.key} ${ticket.title}` : undefined}
            >
              {ticketError ? (
                <span className="text-status-danger">The ticket didn't load: {ticketError}</span>
              ) : (
                <>
                  <span className="text-muted-foreground">For ticket </span>
                  {ticket ? `${ticket.key} ${ticket.title}` : "…"}
                  <span className="text-muted-foreground">
                    : linked as it starts, its members work in the ticket's workspace.
                  </span>
                </>
              )}
            </p>
          )}
        </div>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="room-project">Project</FieldLabel>
            {projects ? (
              <NativeSelect
                id="room-project"
                value={projectId}
                // A ticket's room works in the ticket's project.
                disabled={forTicket !== undefined}
                onChange={(e) => {
                  setPicked(e.target.value);
                  setMembers(null);
                }}
              >
                {projects.map((p) => (
                  <NativeSelectOption key={p.id} value={p.id}>
                    {p.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : (
              <Skeleton className="h-9" />
            )}
          </Field>
          <Field>
            <FieldLabel htmlFor="room-title">Title</FieldLabel>
            <Input
              id="room-title"
              value={title}
              maxLength={120}
              placeholder="e.g. Review the parser change"
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="room-goal">Goal</FieldLabel>
            <Textarea
              id="room-goal"
              value={goal}
              className="min-h-24"
              placeholder="What the room is for."
              onChange={(e) => setGoal(e.target.value)}
            />
            <FieldDescription>
              The room's lead and every member start with this as their brief.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel>First members (optional)</FieldLabel>
            <FieldDescription>
              Each member's part says the outcome it owns, what it does for it and whom it reports
              to. The room's lead adds more as the work needs them.
            </FieldDescription>
            {rosterError && (
              <p className="text-sm text-status-danger">
                The roles didn't load: {rosterError}{" "}
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className="px-0"
                  onClick={retryRoster}
                >
                  Retry
                </Button>
              </p>
            )}
            {!roles && !rosterError && <Skeleton className="h-9" />}
            {roles && usable.length === 0 && (
              <p className="text-sm text-muted-foreground">
                The library has no agents yet. Add an agent file to the library (Harness) to hire a
                role.
              </p>
            )}
            {list.map((m, i) => (
              <div key={i} className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={`Member ${i + 1} name`}
                    className="w-40"
                    value={m.name}
                    onChange={(e) => setMember(i, { name: e.target.value })}
                  />
                  <NativeSelect
                    aria-label={`Member ${i + 1} role`}
                    className="min-w-0 flex-1"
                    value={m.role}
                    onChange={(e) => setMember(i, { role: e.target.value })}
                  >
                    {usable.map((r) => (
                      <NativeSelectOption key={r.name} value={r.name}>
                        {r.name}
                        {r.description ? ` · ${r.description}` : ""}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove member ${m.name}`}
                    onClick={() => setMembers(list.filter((_, j) => j !== i))}
                  >
                    <XIcon />
                  </Button>
                </div>
                <Input
                  aria-label={`Member ${i + 1} part`}
                  value={m.part ?? ""}
                  placeholder="Its part (optional)"
                  onChange={(e) => setMember(i, { part: e.target.value })}
                />
              </div>
            ))}
            {usable.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit"
                onClick={addMember}
              >
                <PlusIcon />
                Add member
              </Button>
            )}
          </Field>
          {projectId && !leadReady && (
            <p className="text-sm text-muted-foreground">
              A room is led by a lead session of its own, and the lead can't see this project yet.
              Tick it for the lead in Settings, Lead.
            </p>
          )}
        </FieldGroup>
        {error && <p className="text-sm text-status-danger">{error}</p>}
        <div>
          <Button type="submit" disabled={!ready}>
            {busy && <Spinner />}
            Start the room
          </Button>
        </div>
      </form>
    </div>
  );
}
