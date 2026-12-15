// Schedules in Settings (spec 6): the list of schedules, each with when it is
// next due (or Off), its switch and its actions; the form to create one; and
// one schedule with its switch, Run now, its form and its past runs, each
// linked to its session. The page's `item` says which: none (the list), "new"
// or a schedule's id. It reads and acts through the schedules verbs only
// (P4); each row subscribes to its own schedule (D13).

import {
  closeSettings,
  errorText,
  openSettings,
  openView,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
  useIds,
  useItem,
  useUnsavedSettings,
  type SettingsPageProps,
} from "@dev-hub/core/client";
import {
  ActionsMenu,
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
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
  RowMenus,
  Skeleton,
  Spinner,
  Switch,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from "@dev-hub/core/ui";
import { ArrowLeftIcon, CalendarClockIcon, PlayIcon, PlusIcon } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { isLoose, PERMISSION_MODES, type PermissionMode, type Schedule } from "../contract.ts";
import { DAY_NAMES, describeRule } from "../rule.ts";
import {
  draftOf,
  inputOf,
  NEW_DRAFT,
  openingDraft,
  useProposedEdit,
  whenLabel,
  type Draft,
} from "./apply.ts";
import {
  createSchedule,
  projectsStore,
  retrySchedules,
  runSchedule,
  schedulesStore,
  switchSchedule,
  updateSchedule,
  useNow,
  useProjectChoices,
  useProjectName,
  useRuns,
  useSchedule,
  useSchedulesLoad,
} from "./data.ts";
import {
  MODE_INFO,
  NEW_SCHEDULE,
  OUTCOME,
  SCHEDULES_SETTINGS,
  scheduleActions,
  type Run,
} from "./parts.tsx";

const fullTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const toList = () => openSettings(SCHEDULES_SETTINGS);

export function SchedulesSettings({ item }: SettingsPageProps) {
  const load = useSchedulesLoad();
  const id = item && item !== NEW_SCHEDULE ? item : "";
  const schedule = useSchedule(id);
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-label="Loading schedules">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load the schedules</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={retrySchedules}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!item) {
    return (
      <div className="flex flex-col gap-4">
        <ScheduleList />
        <TriggersLink />
      </div>
    );
  }
  return (
    <div className="@container flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        {/* In a wrapper so the button keeps its own width. */}
        <div>
          <Button variant="ghost" size="sm" className="-ml-2" onClick={toList}>
            <ArrowLeftIcon />
            All schedules
          </Button>
        </div>
        <h4 className="truncate text-sm font-medium" title={schedule?.name}>
          {item === NEW_SCHEDULE ? "New schedule" : (schedule?.name ?? "Schedule")}
        </h4>
      </div>
      {item === NEW_SCHEDULE && <NewSchedule />}
      {id && schedule && <ExistingSchedule key={schedule.id} schedule={schedule} />}
      {id && !schedule && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>This schedule is gone</EmptyTitle>
            <EmptyDescription>
              It was deleted, or its project was removed. The sessions it started stay in the
              Sessions list.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={toList}>
              All schedules
            </Button>
          </EmptyContent>
        </Empty>
      )}
    </div>
  );
}

/**
 * The pointer to Triggers, which act on items (a ticket done for a day), not on
 * the clock. Features share only page ids, so the id is spelled here.
 */
function TriggersLink() {
  return (
    <p className="text-sm text-muted-foreground">
      To act on a ticket by itself, when it has been in some state for a time, use{" "}
      <Button
        variant="link"
        className="h-auto p-0 text-sm"
        onClick={() => openSettings("triggers")}
      >
        Triggers
      </Button>
      .
    </p>
  );
}

/** Every schedule, one row each, and the way to a new one. */
function ScheduleList() {
  const ids = useIds(schedulesStore);
  const [error, setError] = useState<string>();
  const run: Run = (action) => {
    setError(undefined);
    action.catch((e: unknown) => setError(errorText(e)));
  };
  const create = (
    <Button size="sm" onClick={() => openSettings(SCHEDULES_SETTINGS, NEW_SCHEDULE)}>
      <PlusIcon />
      New schedule
    </Button>
  );
  if (ids.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CalendarClockIcon />
          </EmptyMedia>
          <EmptyTitle>No schedules yet</EmptyTitle>
          <EmptyDescription>
            A schedule sends a prompt on a time rule: each time it is due, dev-hub starts a new
            session in its project.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>{create}</EmptyContent>
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {/* In a wrapper so the button keeps its own width. */}
      <div>{create}</div>
      {error && (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      )}
      <ul className="flex flex-col divide-y rounded-lg border">
        {ids.map((id) => (
          <ScheduleRow key={id} id={id} run={run} />
        ))}
      </ul>
    </div>
  );
}

function ScheduleRow({ id, run }: { id: string; run: Run }) {
  const schedule = useSchedule(id);
  const project = useProjectName(schedule?.projectId ?? "");
  const now = useNow();
  if (!schedule) return null;
  // What the person would act on comes before the due time: the last run failed or is held.
  const trouble =
    schedule.on &&
    (schedule.lastRun?.outcome === "failed" || schedule.lastRun?.outcome === "waiting")
      ? OUTCOME[schedule.lastRun.outcome]
      : undefined;
  const when = !schedule.on ? "Off" : schedule.nextAt ? whenLabel(schedule.nextAt, now) : "";
  const detail = `${project ?? "A removed project"} · ${describeRule(schedule.rule)}`;
  return (
    <li>
      <RowMenus
        label={schedule.name}
        actions={() => scheduleActions(schedule, { open: true, run })}
        className="gap-2 py-1.5 pr-2 pl-1"
      >
        <Button
          variant="ghost"
          className="h-auto min-w-0 flex-1 justify-start gap-3 px-2 py-1.5 font-normal"
          title={`${schedule.name}\n${detail}`}
          onClick={() => openSettings(SCHEDULES_SETTINGS, id)}
        >
          <span className="flex min-w-0 flex-1 flex-col text-start">
            <span className={cn("truncate font-medium", !schedule.on && "text-muted-foreground")}>
              {schedule.name}
            </span>
            <span className="truncate text-xs text-muted-foreground">{detail}</span>
          </span>
          {trouble ? (
            <span className={cn("shrink-0 text-xs font-medium", trouble.tone)}>
              {schedule.lastRun?.outcome === "failed" ? "Failed" : "Waiting"}
            </span>
          ) : (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{when}</span>
          )}
        </Button>
        <Switch
          aria-label={`${schedule.name}: on`}
          checked={schedule.on}
          onCheckedChange={(on) => run(switchSchedule(schedule, on))}
        />
      </RowMenus>
    </li>
  );
}

function NewSchedule() {
  const projectIds = useProjectChoices();
  const [draft, setDraft] = useState<Draft>(NEW_DRAFT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // With one project there is nothing to choose.
  const only = projectIds.length === 1 ? projectIds[0]! : "";
  const filled = draft.projectId ? draft : { ...draft, projectId: only };
  // Leaving with something typed asks first.
  useUnsavedSettings(JSON.stringify(draft) !== JSON.stringify(NEW_DRAFT));
  if (projectIds.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No project to schedule in yet</EmptyTitle>
          <EmptyDescription>
            A schedule starts its sessions in one project. Add a project folder first.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            variant="outline"
            onClick={() => openSettings(SETTINGS_PROJECTS, SETTINGS_PROJECTS_ADD)}
          >
            Add a project folder
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  const save = async () => {
    const { input, error: missing } = inputOf(filled);
    if (!input) return setError(missing);
    setBusy(true);
    setError(undefined);
    try {
      const schedule = await createSchedule(input);
      // Saved: the draft is no edit to ask about.
      openSettings(SCHEDULES_SETTINGS, schedule.id, { discard: true });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <>
      <p className="text-sm text-muted-foreground">
        A schedule sends a prompt on a time rule: each time it is due, dev-hub starts a new session
        in the project, whether or not dev-hub's page is open. The work is there when you look.
      </p>
      <ScheduleForm
        draft={filled}
        onChange={setDraft}
        onSubmit={() => void save()}
        error={error}
        errorTitle="Couldn't create the schedule"
      >
        <Button type="submit" disabled={busy}>
          {busy && <Spinner />}
          Create schedule
        </Button>
      </ScheduleForm>
    </>
  );
}

function ExistingSchedule({ schedule }: { schedule: Schedule }) {
  const [draft, setDraft] = useState(() => openingDraft(schedule));
  /** The schedule the draft started from: untouched, the form follows every change. */
  const [base, setBase] = useState(schedule);
  const [filled, setFilled] = useState(
    () => JSON.stringify(draft) !== JSON.stringify(draftOf(schedule)),
  );
  // Edit of a proposal while this form is already open.
  useProposedEdit(schedule.id, (patch) => {
    setDraft(draftOf({ ...schedule, ...patch }));
    setBase(schedule);
    setFilled(true);
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [starting, setStarting] = useState(false);
  const now = useNow();
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(base));
  useUnsavedSettings(dirty);
  // Someone else (an agent, another window) changed what the form edits while an edit is under way.
  const changedElsewhere =
    dirty &&
    JSON.stringify(draftOf(schedule)) !== JSON.stringify(draftOf(base)) &&
    JSON.stringify(draftOf(schedule)) !== JSON.stringify(draft);

  useEffect(() => {
    if (!dirty && schedule !== base) {
      setDraft(draftOf(schedule));
      setBase(schedule);
    }
  }, [schedule, base, dirty]);

  const discard = () => {
    setFilled(false);
    setDraft(draftOf(schedule));
    setBase(schedule);
    setError(undefined);
  };
  const run = (action: Promise<unknown>) => {
    setActionError(undefined);
    action.catch((e: unknown) => setActionError(errorText(e)));
  };
  const save = async () => {
    const { input, error: missing } = inputOf(draft);
    if (!input) return setError(missing);
    setBusy(true);
    setError(undefined);
    try {
      const { projectId: _fixed, ...changes } = input;
      const { schedule: saved } = await updateSchedule(schedule, changes);
      setBase(saved);
      setDraft(draftOf(saved));
      setFilled(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const runNow = async () => {
    setStarting(true);
    setActionError(undefined);
    try {
      await runSchedule(schedule);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setStarting(false);
    }
  };
  const switchId = `schedule-on-${schedule.id}`;
  return (
    <>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 basis-48 text-sm text-muted-foreground">
            {describeRule(schedule.rule)}
            {schedule.on && schedule.nextAt ? (
              <>
                {" · next "}
                <span title={fullTime(schedule.nextAt)}>{whenLabel(schedule.nextAt, now)}</span>
              </>
            ) : (
              " · switched off"
            )}
          </p>
          <div className="flex items-center gap-2">
            <Switch
              id={switchId}
              checked={schedule.on}
              onCheckedChange={(on) => run(switchSchedule(schedule, on))}
            />
            <FieldLabel htmlFor={switchId} className="w-auto">
              {schedule.on ? "On" : "Off"}
            </FieldLabel>
          </div>
          <Button variant="outline" size="sm" disabled={starting} onClick={() => void runNow()}>
            {starting ? <Spinner /> : <PlayIcon />}
            Run now
          </Button>
          <ActionsMenu
            label="Schedule actions"
            actions={() => scheduleActions(schedule, { open: false, run })}
          />
        </div>
        {actionError && (
          <p role="alert" className="text-sm text-status-danger">
            {actionError}
          </p>
        )}
      </div>
      {filled && dirty && (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>Filled in from a setting proposal.</span>
            <Button variant="outline" size="sm" onClick={discard}>
              Reset
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {changedElsewhere && (
        <Alert>
          <AlertTitle>This schedule changed while you edited</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>Saving keeps your version of every field and replaces the newer one.</span>
            <Button variant="outline" size="sm" onClick={discard}>
              Load the newer version
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <ScheduleForm
        draft={draft}
        onChange={setDraft}
        onSubmit={() => void save()}
        error={error}
        errorTitle="Couldn't save the schedule"
        existing
      >
        <Button type="submit" disabled={!dirty || busy}>
          {busy && <Spinner />}
          Save
        </Button>
        <Button type="button" variant="outline" disabled={!dirty || busy} onClick={discard}>
          Discard changes
        </Button>
      </ScheduleForm>
      <Runs schedule={schedule} now={now} />
    </>
  );
}

function ScheduleForm(props: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  onSubmit: () => void;
  error: string | undefined;
  errorTitle: string;
  /** An existing schedule's project is fixed. */
  existing?: boolean;
  children: ReactNode;
}) {
  const { draft, onChange, error, existing } = props;
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const projectIds = useProjectChoices();
  const projectName = useProjectName(draft.projectId);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    props.onSubmit();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="schedule-name">Name</FieldLabel>
          <Input
            id="schedule-name"
            maxLength={200}
            value={draft.name}
            placeholder="Morning dependency check"
            onChange={(e) => set({ name: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-project">Project</FieldLabel>
          {existing ? (
            <>
              <Input id="schedule-project" readOnly value={projectName ?? "A removed project"} />
              <FieldDescription>
                A schedule stays in its project. To move it, create one there and delete this one.
              </FieldDescription>
            </>
          ) : (
            <Select value={draft.projectId} onValueChange={(projectId) => set({ projectId })}>
              <SelectTrigger id="schedule-project" className="w-full">
                <SelectValue placeholder="Choose a project" />
              </SelectTrigger>
              <SelectContent>
                {projectIds.map((id) => (
                  <ProjectOption key={id} id={id} />
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-prompt">Prompt</FieldLabel>
          <Textarea
            id="schedule-prompt"
            className="min-h-32"
            value={draft.prompt}
            placeholder="Check for dependency updates and open a branch with the safe ones."
            onChange={(e) => set({ prompt: e.target.value })}
          />
          <FieldDescription>
            The first message of each run's session. Each run starts fresh, so say everything it
            needs; /commands and @files work as in a session.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel id="schedule-kind-label">When</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            aria-labelledby="schedule-kind-label"
            value={draft.kind}
            onValueChange={(kind) => kind && set({ kind: kind as Draft["kind"] })}
          >
            <ToggleGroupItem value="daily">At a time of day</ToggleGroupItem>
            <ToggleGroupItem value="every">Every so often</ToggleGroupItem>
          </ToggleGroup>
          {draft.kind === "daily" ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <FieldLabel htmlFor="schedule-time" className="w-auto font-normal">
                  At
                </FieldLabel>
                <Input
                  id="schedule-time"
                  type="time"
                  className="w-32"
                  value={draft.time}
                  onChange={(e) => set({ time: e.target.value })}
                />
              </div>
              <ToggleGroup
                type="multiple"
                variant="outline"
                size="sm"
                aria-label="Days it runs on"
                className="flex-wrap"
                value={draft.weekdays.map(String)}
                onValueChange={(days) => set({ weekdays: days.map(Number) })}
              >
                {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                  <ToggleGroupItem key={day} value={String(day)}>
                    {DAY_NAMES[day]}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <FieldDescription>
                {draft.weekdays.length === 0 || draft.weekdays.length === 7
                  ? "Every day. Choose days to run only on those."
                  : "Only on the chosen days."}{" "}
                Times are this machine's local time.
              </FieldDescription>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <FieldLabel htmlFor="schedule-amount" className="w-auto font-normal">
                  Every
                </FieldLabel>
                <Input
                  id="schedule-amount"
                  type="number"
                  min={1}
                  className="w-24"
                  value={draft.amount}
                  onChange={(e) => set({ amount: e.target.value })}
                />
                <Select
                  value={draft.unit}
                  onValueChange={(unit) => set({ unit: unit as Draft["unit"] })}
                >
                  <SelectTrigger aria-label="Unit">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="minutes">minutes</SelectItem>
                    <SelectItem value="hours">hours</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <FieldDescription>
                Five minutes at least. A due time is skipped while the run before it still works.
              </FieldDescription>
            </div>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-mode">Permission mode</FieldLabel>
          <Select
            value={draft.permissionMode}
            onValueChange={(mode) => set({ permissionMode: mode as PermissionMode })}
          >
            <SelectTrigger id="schedule-mode" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PERMISSION_MODES.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {MODE_INFO[mode].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>{MODE_INFO[draft.permissionMode].detail}</FieldDescription>
        </Field>
        {isLoose(draft.permissionMode) && (
          <Alert>
            <AlertTitle>Runs work without you</AlertTitle>
            <AlertDescription>
              In this mode a run changes the project while nobody watches. Only you can set it: an
              agent can't change, switch or run this schedule.
            </AlertDescription>
          </Alert>
        )}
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
  const name = useItem(projectsStore, id, (p) => p?.name);
  return <SelectItem value={id}>{name ?? id}</SelectItem>;
}

function Runs({ schedule, now }: { schedule: Schedule; now: number }) {
  const { load, retry } = useRuns(schedule);
  return (
    <section aria-labelledby="schedule-runs" className="flex flex-col gap-2">
      <h5 id="schedule-runs" className="text-sm font-medium">
        Past runs
      </h5>
      {load.state === "loading" && <Skeleton className="h-8 w-full" />}
      {load.state === "error" && (
        <div className="flex items-center gap-2 text-sm text-status-danger">
          <span className="min-w-0 flex-1">Couldn't load the runs: {load.message}</span>
          <Button variant="outline" size="sm" onClick={retry}>
            Retry
          </Button>
        </div>
      )}
      {load.state === "ready" && load.runs.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No runs yet. It runs when it is next due, or press Run now.
        </p>
      )}
      {load.state === "ready" && load.runs.length > 0 && (
        <ul className="flex flex-col divide-y divide-border rounded-md border">
          {load.runs.map((r) => {
            const { label, tone, Icon } = OUTCOME[r.outcome];
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span
                  className={cn("flex shrink-0 items-center gap-1.5 text-sm font-medium", tone)}
                >
                  <Icon className="size-3.5" aria-hidden />
                  {label}
                </span>
                <span className="shrink-0 text-sm text-muted-foreground" title={fullTime(r.at)}>
                  {whenLabel(r.at, now)}
                </span>
                <span className="min-w-0 flex-1 basis-40 text-sm text-muted-foreground">
                  {r.note}
                </span>
                {r.sessionId && (
                  <Button
                    variant="outline"
                    size="sm"
                    title="Closes Settings and opens the session. Alt-click opens it in the right pane."
                    onClick={(e) => {
                      openView(
                        { kind: "session", params: { id: r.sessionId! } },
                        e.altKey ? "right" : "center",
                      );
                      closeSettings();
                    }}
                  >
                    {r.outcome === "skipped" ? "Open the earlier run" : "Open session"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
