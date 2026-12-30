// A trigger as a form shaped like its sentence (spec 14): "When a [ticket] in
// [scope] matches [conditions] for at least [time], do [actions]". Conditions
// are core's ConditionRow over the catalogue's subjects for the scope; each
// action carries its class badge and its own options. The same form creates a
// trigger and edits one (an existing trigger's scope is fixed).

import { useCustomisation } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConditionRow,
  fresh,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
  Textarea,
} from "@dev-hub/core/ui";
import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import {
  isLoose,
  KINDS,
  PERMISSION_MODES,
  SCRIPT_TIMEOUT_MAX,
  type ActionType,
  type Trigger,
} from "../contract.ts";
import {
  actionWarnings,
  ALL_PROJECTS,
  draftAction,
  hasText,
  heldMinutes,
  KIND_NOUN,
  sentenceOf,
  staleOf,
  type Draft,
  type DraftAction,
} from "./apply.ts";
import {
  kindOf,
  useCatalogue,
  useModels,
  useProjectChoices,
  useProjectName,
  type Catalogue,
} from "./data.ts";
import { CommandEditor } from "./CommandEditor.tsx";
import { ClassBadge } from "./parts.tsx";
import { RUNS_PER_HOUR } from "../contract.ts";

export function TriggerForm(props: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  onSubmit: () => void;
  error: string | undefined;
  errorTitle: string;
  /** An existing trigger's scope is fixed. */
  existing?: boolean;
  /** The saved trigger, for the parts that act on it (a script's command). */
  saved?: Trigger;
  children: ReactNode;
}) {
  const { draft, onChange, error, existing } = props;
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const scopeProject = draft.scope && draft.scope !== ALL_PROJECTS ? draft.scope : null;
  const load = useCatalogue(scopeProject);
  const catalogue = load.state === "ready" ? load.value : null;
  const projectIds = useProjectChoices();
  const projectName = useProjectName(scopeProject ?? "");
  const scopeName =
    draft.scope === ALL_PROJECTS ? "all projects" : scopeProject ? (projectName ?? "") : "";
  const kind = kindOf(catalogue, draft.kind);
  const models = useModels(
    scopeProject,
    draft.actions.some((a) => a.type === "startSession"),
  );
  const subjects = kind?.subjects ?? [];
  const labels = Object.fromEntries(subjects.map((s) => [s.name, s.label ?? s.name]));
  // Only a ticket's thread takes a comment (a session has none), and only a workspace is removed.
  // A move names a state of one project's structure.
  const fits = (type: string, kind: string) =>
    (type !== "comment" || kind !== "session") &&
    (type !== "removeWorkspace" || kind === "workspace");
  const offered = (catalogue?.actions ?? []).filter(
    (a) => fits(a.type, draft.kind) && (a.type !== "moveTicket" || scopeProject !== null),
  );
  const setKind = (next: string) =>
    next !== draft.kind &&
    set({
      kind: next as Draft["kind"],
      conditions: [],
      actions: draft.actions
        .filter((a) => fits(a.type, next))
        // A text naming the other kind's placeholders would be refused: it is written again.
        .map((a) => ({
          ...a,
          text: a.text.includes(`{${draft.kind}.`) ? "" : a.text,
          prompt: a.prompt.includes(`{${draft.kind}.`) ? "" : a.prompt,
          bindTicket: a.type === "startSession" ? next === "ticket" : a.bindTicket,
        })),
    });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    props.onSubmit();
  };
  const setAction = (i: number, patch: Partial<DraftAction>) =>
    set({ actions: draft.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  // Until the subjects are read, nothing can be called gone.
  const stale = catalogue ? staleOf(draft.conditions, subjects) : new Set<string>();
  const names = { labels: {}, stale };
  const startDoc = useCustomisation(draft.scope, "tickets", "start")?.document;
  const projectInRoom = (startDoc as { as?: string } | undefined)?.as === "room";
  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <p className="rounded-md bg-muted px-3 py-2 text-sm" aria-live="polite">
        {sentenceOf(
          {
            kind: draft.kind,
            conditions: draft.conditions,
            heldForMin: heldMinutes(draft),
            actions: draft.actions,
          },
          labels,
          scopeName || undefined,
        )}
      </p>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="trigger-name">Name</FieldLabel>
          <Input
            id="trigger-name"
            maxLength={200}
            value={draft.name}
            placeholder="Done cleanup"
            onChange={(e) => set({ name: e.target.value })}
          />
          <FieldDescription>
            Its comments and notices carry the name, so say what it does.
          </FieldDescription>
        </Field>
        <div className="flex flex-wrap gap-4">
          <p className="flex items-end pb-2 text-sm font-medium">When a</p>
          <Field className="w-40">
            <FieldLabel htmlFor="trigger-kind" className="sr-only">
              Kind of item
            </FieldLabel>
            {existing ? (
              <Input id="trigger-kind" readOnly value={KIND_NOUN[draft.kind]} />
            ) : (
              <Select value={draft.kind} onValueChange={setKind}>
                <SelectTrigger id="trigger-kind" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KINDS.map((k) => (
                    <SelectItem key={k} value={k}>
                      {KIND_NOUN[k]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          <p className="flex items-end pb-2 text-sm font-medium">in</p>
          <Field className="min-w-48 flex-1 basis-48">
            <FieldLabel htmlFor="trigger-scope" className="sr-only">
              Project
            </FieldLabel>
            {existing ? (
              <Input
                id="trigger-scope"
                readOnly
                value={
                  draft.scope === ALL_PROJECTS
                    ? "All projects"
                    : (projectName ?? "A removed project")
                }
              />
            ) : (
              <Select value={draft.scope} onValueChange={(scope) => set({ scope })}>
                <SelectTrigger id="trigger-scope" className="w-full">
                  <SelectValue placeholder="Choose a project" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
                  {projectIds.map((id) => (
                    <ProjectOption key={id} id={id} />
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </div>
        {existing && (
          <FieldDescription>
            A trigger stays in its project. To move it, create one there and delete this one.
          </FieldDescription>
        )}
        <Field>
          <FieldLabel id="trigger-conditions">matches</FieldLabel>
          {load.state === "loading" && <Skeleton className="h-8 w-full" aria-label="Loading" />}
          {load.state === "error" && (
            <p role="alert" className="text-sm text-status-danger">
              Couldn't read what a trigger can use: {load.message}
            </p>
          )}
          <div role="group" aria-labelledby="trigger-conditions" className="flex flex-col gap-2">
            {draft.conditions.map((c, i) => (
              <ConditionRow
                key={i}
                first={i === 0}
                label={`Condition ${i + 1}`}
                condition={c}
                subjects={subjects}
                names={names}
                onChange={(next) =>
                  set({ conditions: draft.conditions.map((x, j) => (j === i ? next : x)) })
                }
                onRemove={() => set({ conditions: draft.conditions.filter((_, j) => j !== i) })}
              />
            ))}
          </div>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={subjects.length === 0}
              onClick={() => set({ conditions: [...draft.conditions, fresh(subjects[0]!)] })}
            >
              <PlusIcon />
              Add a condition
            </Button>
          </div>
        </Field>
        <Field>
          <FieldLabel htmlFor="trigger-held">for at least</FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="trigger-held"
              type="number"
              min={0}
              className="w-24"
              value={draft.heldAmount}
              onChange={(e) => set({ heldAmount: e.target.value })}
            />
            <Select
              value={draft.heldUnit}
              onValueChange={(heldUnit) => set({ heldUnit: heldUnit as Draft["heldUnit"] })}
            >
              <SelectTrigger aria-label="Unit">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="minutes">minutes</SelectItem>
                <SelectItem value="hours">hours</SelectItem>
                <SelectItem value="days">days</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <FieldDescription>
            How long the conditions must keep holding before it acts; 0 acts at once, 30 days is the
            most. It acts once each time an item starts matching.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel id="trigger-actions">do</FieldLabel>
          <ul aria-labelledby="trigger-actions" className="flex flex-col gap-3">
            {draft.actions.map((a, i) => (
              <ActionEditor
                key={i}
                action={a}
                index={i}
                catalogue={catalogue}
                models={models}
                kind={draft.kind}
                projectInRoom={projectInRoom}
                saved={props.saved}
                noSessionCondition={!draft.conditions.some((c) => c.on === "session")}
                onChange={(patch) => setAction(i, patch)}
                onRemove={() => set({ actions: draft.actions.filter((_, j) => j !== i) })}
              />
            ))}
          </ul>
          <Select
            // Always empty: a pick adds an action and the select starts over.
            value=""
            onValueChange={(type) =>
              set({ actions: [...draft.actions, draftAction(type as ActionType, draft.kind)] })
            }
          >
            <SelectTrigger aria-label="Add an action" className="w-fit">
              <SelectValue placeholder="Add an action…" />
            </SelectTrigger>
            <SelectContent>
              {offered.map((a) => (
                <SelectItem key={a.type} value={a.type}>
                  {a.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {kind && kind.placeholders.length > 0 && (
            <FieldDescription>
              Texts may use{" "}
              {kind.placeholders.map((p) => (
                <code key={p.name} className="mx-0.5 rounded bg-muted px-1" title={p.description}>
                  {`{${p.name}}`}
                </code>
              ))}
              , filled in for the item.
            </FieldDescription>
          )}
        </Field>
        {draft.scope === ALL_PROJECTS &&
          draft.actions.some(
            (a) =>
              catalogue?.actions.find((c) => c.type === a.type)?.class === "yours" ||
              (a.type === "startSession" && (a.as === "room" || isLoose(a.permissionMode))),
          ) && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <Switch
                  id="trigger-allow-yours"
                  checked={draft.allowYoursAll}
                  onCheckedChange={(allowYoursAll) => set({ allowYoursAll })}
                />
                <FieldLabel htmlFor="trigger-allow-yours" className="w-auto font-normal">
                  Allow my actions in every project
                </FieldLabel>
              </div>
              <FieldDescription>
                An action marked “Yours only” runs in a trigger for all projects only with this. You
                approve it again when you switch the trigger on.
              </FieldDescription>
            </div>
          )}
        <Field>
          <FieldLabel htmlFor="trigger-rate">Most runs per hour</FieldLabel>
          <Input
            id="trigger-rate"
            type="number"
            min={1}
            max={RUNS_PER_HOUR}
            className="w-24"
            value={draft.maxPerHour}
            onChange={(e) => set({ maxPerHour: e.target.value })}
          />
          <FieldDescription>
            A busy hour is paced: runs over the limit wait for the next window. {RUNS_PER_HOUR} is
            the most any trigger may have.
          </FieldDescription>
        </Field>
      </FieldGroup>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>{props.errorTitle}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">{props.children}</div>
    </form>
  );
}

function ProjectOption({ id }: { id: string }) {
  const name = useProjectName(id);
  return <SelectItem value={id}>{name ?? id}</SelectItem>;
}

function ActionEditor(props: {
  action: DraftAction;
  index: number;
  catalogue: Catalogue | null;
  /** Model values to offer; any value may still be typed. */
  models: string[];
  kind: Draft["kind"];
  /** The project starts its tickets in a room. */
  projectInRoom: boolean;
  saved: Trigger | undefined;
  /** No condition names the workspace's session: a removal skipped for a live one isn't retried. */
  noSessionCondition: boolean;
  onChange: (patch: Partial<DraftAction>) => void;
  onRemove: () => void;
}) {
  const { action, index, catalogue, models, kind, projectInRoom, saved, noSessionCondition } =
    props;
  const { onChange, onRemove } = props;
  const info = catalogue?.actions.find((a) => a.type === action.type);
  const loose = action.type === "startSession" && isLoose(action.permissionMode);
  const room = action.type === "startSession" && action.as === "room";
  const warnings = actionWarnings(action, kindOf(catalogue, kind)?.placeholders ?? []);
  const label = `Action ${index + 1}, ${info?.label ?? action.type}`;
  return (
    <li className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-sm font-medium">{info?.label ?? action.type}</span>
        <ClassBadge value={loose || room ? "yours" : (info?.class ?? "safe")} />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Remove ${label}`}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      </div>
      {info && <p className="text-xs text-muted-foreground">{info.description}</p>}
      {hasText(action.type) && (
        <Textarea
          aria-label={`${label}: text`}
          className="min-h-16"
          maxLength={1500}
          value={action.text}
          placeholder={
            {
              session: "{session.title} sat idle.",
              pull: "{pull.title} is {pull.state}.",
              workspace: "Workspace removed: {workspace.report}",
            }[kind as string] ?? "{ticket.key} {ticket.title} is done."
          }
          onChange={(e) => onChange({ text: e.target.value })}
        />
      )}
      {action.type === "startSession" && (
        <div className="flex flex-col gap-3">
          <Textarea
            aria-label={`${label}: prompt`}
            className="min-h-20"
            maxLength={1500}
            value={action.prompt}
            placeholder={
              kind === "session"
                ? "Pick up where {session.title} stopped."
                : "Review {ticket.key} {ticket.title} and report what is left."
            }
            onChange={(e) => onChange({ prompt: e.target.value })}
          />
          <div className="flex items-center gap-2">
            <Switch
              id={`bind-${index}`}
              checked={action.bindTicket}
              onCheckedChange={(bindTicket) => onChange({ bindTicket, as: "session" })}
            />
            <FieldLabel htmlFor={`bind-${index}`} className="w-auto font-normal">
              Start it as work on the item's ticket
            </FieldLabel>
          </div>
          {action.bindTicket && (
            <Field className="w-72">
              <FieldLabel htmlFor={`as-${index}`}>Start the ticket in</FieldLabel>
              <Select
                value={action.as}
                onValueChange={(v) =>
                  onChange(
                    v === "room"
                      ? { as: "room", permissionMode: "default", model: "" }
                      : { as: "session" },
                  )
                }
              >
                <SelectTrigger id={`as-${index}`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="session">A session</SelectItem>
                  <SelectItem value="room">A room</SelectItem>
                </SelectContent>
              </Select>
              {projectInRoom && !room && (
                <FieldDescription>This project starts its tickets in a room.</FieldDescription>
              )}
            </Field>
          )}
          {room ? (
            <FieldDescription>
              The room starts with its lead, which adds members; they start in your start mode, so
              they may work without asking. Skipped while the ticket has an open room.
            </FieldDescription>
          ) : (
            <>
              <div className="flex flex-wrap gap-4">
                <Field className="w-56">
                  <FieldLabel htmlFor={`mode-${index}`}>Permission mode</FieldLabel>
                  <Select
                    value={action.permissionMode}
                    onValueChange={(permissionMode) =>
                      onChange({ permissionMode: permissionMode as DraftAction["permissionMode"] })
                    }
                  >
                    <SelectTrigger id={`mode-${index}`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PERMISSION_MODES.map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {mode}
                          {isLoose(mode) ? " (yours only)" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field className="w-48">
                  <FieldLabel htmlFor={`model-${index}`}>Model</FieldLabel>
                  <Input
                    id={`model-${index}`}
                    maxLength={200}
                    value={action.model}
                    placeholder="Your default"
                    list={`models-${index}`}
                    onChange={(e) => onChange({ model: e.target.value })}
                  />
                  <datalist id={`models-${index}`}>
                    {models.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </Field>
              </div>
              <FieldDescription>
                {loose
                  ? "A looser mode works without asking. Only you can choose it, and the session starts without the session that made this trigger, so no agent can steer it."
                  : "Default asks before edits and commands; plan only reads and plans. Your start mode never loosens it."}
              </FieldDescription>
            </>
          )}
        </div>
      )}
      {action.type === "moveTicket" && (
        <Field>
          <FieldLabel htmlFor={`state-${index}`} className="sr-only">
            State to move to
          </FieldLabel>
          <Select value={action.state} onValueChange={(state) => onChange({ state })}>
            <SelectTrigger id={`state-${index}`} className="w-48">
              <SelectValue placeholder="Move to…" />
            </SelectTrigger>
            <SelectContent>
              {(catalogue?.states ?? []).map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
      {action.type === "removeWorkspace" && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Switch
              id={`merged-${index}`}
              checked={action.requireMerged}
              onCheckedChange={(requireMerged) => onChange({ requireMerged })}
            />
            <FieldLabel htmlFor={`merged-${index}`} className="w-auto font-normal">
              Only if its branch is merged (or has no commits of its own)
            </FieldLabel>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              id={`worktree-${index}`}
              checked={action.worktreeOnly}
              onCheckedChange={(worktreeOnly) => onChange({ worktreeOnly })}
            />
            <FieldLabel htmlFor={`worktree-${index}`} className="w-auto font-normal">
              Worktrees only (leave custom workspaces alone)
            </FieldLabel>
          </div>
          <FieldDescription>
            Git deletes the folder's ignored files (.env, local config) with it; the branch stays. A
            squash merge isn't seen as merged, so such a workspace stays.
          </FieldDescription>
        </div>
      )}
      {action.type === "script" && (
        <div className="flex flex-col gap-2">
          <Field className="w-40">
            <FieldLabel htmlFor={`timeout-${index}`}>Time limit (seconds)</FieldLabel>
            <Input
              id={`timeout-${index}`}
              aria-label={`${label}: timeout`}
              type="number"
              min={1}
              max={SCRIPT_TIMEOUT_MAX}
              value={action.timeoutSec}
              onChange={(e) => onChange({ timeoutSec: e.target.value })}
            />
          </Field>
          {saved && action.id && saved.actions.some((a) => a.id === action.id) ? (
            <CommandEditor trigger={saved} actionId={action.id} />
          ) : (
            <FieldDescription>
              Save the trigger first, then set the command here. It is pinned, and you approve it
              when you switch the trigger on.
            </FieldDescription>
          )}
        </div>
      )}
      {action.type === "removeWorkspace" && noSessionCondition && (
        <Alert>
          <TriangleAlertIcon className="text-status-warning" />
          <AlertDescription>
            Nothing here waits for the workspace to have no session. A removal skipped because a
            session runs in it, or for another reason it can tell, isn't tried again until the
            workspace stops matching and matches again. Add "Session is none" to retry.
          </AlertDescription>
        </Alert>
      )}
      {warnings.map((w) => (
        <Alert key={w}>
          <TriangleAlertIcon className="text-status-warning" />
          <AlertDescription>{w}</AlertDescription>
        </Alert>
      ))}
      {(action.type === "stopSessions" || action.type === "archiveSessions") && (
        <div className="flex items-center gap-2">
          <Switch
            id={`include-waiting-${index}`}
            checked={action.includeWaiting}
            onCheckedChange={(includeWaiting) => onChange({ includeWaiting })}
          />
          <FieldLabel htmlFor={`include-waiting-${index}`} className="w-auto font-normal">
            Also {action.type === "stopSessions" ? "stop" : "archive"} sessions waiting for me
          </FieldLabel>
        </div>
      )}
    </li>
  );
}
