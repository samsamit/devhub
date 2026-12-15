// Triggers in Settings (spec 14): the list of triggers, the form for a new one,
// and one trigger with its switch, Test, its form and its runs. The page's
// `item` says which (`readItem`): none (the list), "new" (optionally in a
// project or from a preset) or a trigger's id. It reads and acts through the
// triggers verbs only (P4); each row subscribes to its own trigger (D13).

import {
  errorText,
  openSettings,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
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
  EmptyTitle,
  FieldLabel,
  Skeleton,
  Spinner,
  Switch,
  cn,
} from "@dev-hub/core/ui";
import { ArrowLeftIcon, PlayIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { Trigger } from "../contract.ts";
import {
  agoLabel,
  ALL_PROJECTS,
  asSentence,
  draftOf,
  draftOfPreset,
  durationLabel,
  inputOf,
  NEW_DRAFT,
  readItem,
  type Draft,
} from "./apply.ts";
import {
  createTrigger,
  retryTriggers,
  testDraft,
  testTrigger,
  updateTrigger,
  useNow,
  useProjectChoices,
  useCatalogue,
  useRuns,
  useTrigger,
  useTriggersLoad,
  type TestOut,
} from "./data.ts";
import { SchedulesLink, TriggerList } from "./List.tsx";
import {
  LoadBlock,
  OUTCOME,
  stateText,
  switchTo,
  testRequest,
  triggerActions,
  TRIGGERS_SETTINGS,
  type Run,
} from "./parts.tsx";
import { TriggerForm } from "./TriggerForm.tsx";

const fullTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const toList = () => openSettings(TRIGGERS_SETTINGS);

export function TriggersSettings({ item }: SettingsPageProps) {
  const load = useTriggersLoad();
  const page = readItem(item);
  const trigger = useTrigger(page.kind === "one" ? page.id : "");
  if (load.state !== "ready") {
    return (
      <LoadBlock
        load={load}
        what="the triggers"
        onRetry={retryTriggers}
        skeleton={
          <div className="flex flex-col gap-3" aria-label="Loading triggers">
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        }
      >
        {null}
      </LoadBlock>
    );
  }
  if (page.kind === "list") {
    return (
      <div className="flex flex-col gap-4">
        <TriggerList />
        <SchedulesLink />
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
            All triggers
          </Button>
        </div>
        <h4 className="truncate text-sm font-medium" title={trigger?.name}>
          {page.kind === "new" ? "New trigger" : (trigger?.name ?? "Trigger")}
        </h4>
      </div>
      {page.kind === "new" && <NewTrigger project={page.project} preset={page.preset} />}
      {page.kind === "one" && trigger && <ExistingTrigger key={trigger.id} trigger={trigger} />}
      {page.kind === "one" && !trigger && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>This trigger is gone</EmptyTitle>
            <EmptyDescription>
              It was deleted, or its project was removed. What it did stays.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={toList}>
              All triggers
            </Button>
          </EmptyContent>
        </Empty>
      )}
    </div>
  );
}

function NewTrigger({ project, preset }: { project?: string; preset?: string }) {
  const projectIds = useProjectChoices();
  const presets = useCatalogue(null);
  if (projectIds.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No project to watch yet</EmptyTitle>
          <EmptyDescription>
            A trigger acts on the tickets of a project. Add a project folder first.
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
  if (preset && presets.state === "loading") return <Skeleton className="h-40 w-full" />;
  const chosen =
    presets.state === "ready" ? presets.value.presets.find((p) => p.id === preset) : undefined;
  const initial: Draft = {
    ...(chosen ? draftOfPreset(chosen) : NEW_DRAFT),
    scope: project ?? "",
  };
  return <NewForm key={`${project}/${preset}`} initial={initial} />;
}

function NewForm({ initial }: { initial: Draft }) {
  const [draft, setDraft] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Leaving with something typed asks first.
  useUnsavedSettings(JSON.stringify(draft) !== JSON.stringify(initial));
  const save = async () => {
    const { input, error: missing } = inputOf(draft);
    if (!input) return setError(missing);
    setBusy(true);
    setError(undefined);
    try {
      const made = await createTrigger(draft.scope === ALL_PROJECTS ? null : draft.scope, input);
      // Saved: the draft is no edit to ask about.
      openSettings(TRIGGERS_SETTINGS, made.id, { discard: true });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const test = () => {
    const { input, error: missing } = inputOf(draft);
    if (!input) return Promise.reject(new Error(missing));
    return testDraft(draft.scope === ALL_PROJECTS ? null : draft.scope, input);
  };
  return (
    <>
      <p className="text-sm text-muted-foreground">
        A trigger is created switched off. Test it to see what it would act on, then switch it on:
        that is when you approve what it does.
      </p>
      <TriggerForm
        draft={draft}
        onChange={setDraft}
        onSubmit={() => void save()}
        error={error}
        errorTitle="Couldn't create the trigger"
      >
        <Button type="submit" disabled={busy}>
          {busy && <Spinner />}
          Create trigger
        </Button>
      </TriggerForm>
      <TestPanel test={test} resetKey={JSON.stringify(draft)} />
    </>
  );
}

function ExistingTrigger({ trigger }: { trigger: Trigger }) {
  const [draft, setDraft] = useState(() => draftOf(trigger));
  /** The trigger the draft started from: untouched, the form follows every change. */
  const [base, setBase] = useState(trigger);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const now = useNow();
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(base));
  useUnsavedSettings(dirty);
  // Someone else (an agent, another window) changed what the form edits while an edit is under way.
  const changedElsewhere =
    dirty &&
    JSON.stringify(draftOf(trigger)) !== JSON.stringify(draftOf(base)) &&
    JSON.stringify(draftOf(trigger)) !== JSON.stringify(draft);

  useEffect(() => {
    if (!dirty && trigger !== base) {
      setDraft(draftOf(trigger));
      setBase(trigger);
    }
  }, [trigger, base, dirty]);

  const discard = () => {
    setDraft(draftOf(trigger));
    setBase(trigger);
    setError(undefined);
  };
  const run: Run = (action) => {
    setActionError(undefined);
    action.catch((e: unknown) => setActionError(errorText(e)));
  };
  const save = async () => {
    const { input, error: missing } = inputOf(draft);
    if (!input) return setError(missing);
    setBusy(true);
    setError(undefined);
    try {
      const { trigger: saved } = await updateTrigger(trigger, input);
      setBase(saved);
      setDraft(draftOf(saved));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  // Unsaved edits are tried as typed; a saved trigger as it is stored.
  const test = () => {
    if (!dirty) return testTrigger(trigger);
    const { input, error: missing } = inputOf(draft);
    if (!input) return Promise.reject(new Error(missing));
    return testDraft(trigger.projectId, input);
  };
  const switchId = `trigger-on-${trigger.id}`;
  const on = trigger.state === "on";
  return (
    <>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 basis-48 text-sm text-muted-foreground">
            {stateText(trigger)}
            {trigger.approvedAt && (
              <>
                {" · approved "}
                <span title={fullTime(trigger.approvedAt)}>
                  {agoLabel(trigger.approvedAt, now)}
                </span>
              </>
            )}
          </p>
          <div className="flex items-center gap-2">
            <Switch
              id={switchId}
              checked={on}
              disabled={dirty}
              onCheckedChange={(next) => switchTo(trigger, next, run)}
            />
            <FieldLabel htmlFor={switchId} className="w-auto">
              {on ? "On" : "Off"}
            </FieldLabel>
          </div>
          <ActionsMenu
            label="Trigger actions"
            actions={() => triggerActions(trigger, { open: false, run, dirty })}
          />
        </div>
        {dirty && !on && (
          <p className="text-xs text-muted-foreground">Save your changes before switching it on.</p>
        )}
        {actionError && (
          <p role="alert" className="text-sm text-status-danger">
            {actionError}
          </p>
        )}
      </div>
      {trigger.state === "paused" && (
        <Alert>
          <AlertTitle>Paused</AlertTitle>
          <AlertDescription>
            {asSentence(trigger.pausedReason ?? "it stopped")} It does nothing until you switch it
            on again, which shows what it is now for you to approve.
          </AlertDescription>
        </Alert>
      )}
      {trigger.updatedBy === "agent" && trigger.state !== "on" && (
        <Alert>
          <AlertDescription>
            An agent made the latest change. Read it in the switch-on dialog before you approve it.
          </AlertDescription>
        </Alert>
      )}
      {changedElsewhere && (
        <Alert>
          <AlertTitle>This trigger changed while you edited</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>Saving keeps your version of every field and replaces the newer one.</span>
            <Button variant="outline" size="sm" onClick={discard}>
              Load the newer version
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <TriggerForm
        draft={draft}
        onChange={setDraft}
        onSubmit={() => void save()}
        error={error}
        errorTitle="Couldn't save the trigger"
        existing
        saved={trigger}
      >
        <Button type="submit" disabled={!dirty || busy}>
          {busy && <Spinner />}
          Save
        </Button>
        <Button type="button" variant="outline" disabled={!dirty || busy} onClick={discard}>
          Discard changes
        </Button>
      </TriggerForm>
      <TestPanel test={test} resetKey={JSON.stringify(draft)} autoFor={trigger.id} />
      <Runs trigger={trigger} now={now} />
    </>
  );
}

type Tested =
  | { state: "idle" }
  | { state: "running" }
  | { state: "error"; message: string }
  | { state: "done"; out: TestOut };

/**
 * Test: the items that match now (the first 50), how long each has matched,
 * when each is due and what each action would do. It changes and sends nothing.
 */
function TestPanel({
  test,
  resetKey,
  autoFor,
}: {
  test: () => Promise<TestOut>;
  /** A new key (the form changed) clears a result that no longer fits. */
  resetKey: string;
  /** A trigger whose row menu asked for Test: it runs once on opening. */
  autoFor?: string;
}) {
  const [tested, setTested] = useState<Tested>({ state: "idle" });
  const now = useNow();
  const go = async () => {
    setTested({ state: "running" });
    try {
      setTested({ state: "done", out: await test() });
    } catch (e) {
      setTested({ state: "error", message: errorText(e) });
    }
  };
  useEffect(() => {
    if (autoFor && testRequest.get() === autoFor) {
      testRequest.set(null);
      void go();
    }
    // Once, on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    setTested((t) => (t.state === "done" || t.state === "error" ? { state: "idle" } : t));
  }, [resetKey]);
  return (
    <section aria-labelledby="trigger-test" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h5 id="trigger-test" className="min-w-0 flex-1 text-sm font-medium">
          Test
        </h5>
        <Button
          variant="outline"
          size="sm"
          disabled={tested.state === "running"}
          onClick={() => void go()}
        >
          {tested.state === "running" ? <Spinner /> : <PlayIcon />}
          Test
        </Button>
      </div>
      {tested.state === "idle" && (
        <p className="text-sm text-muted-foreground">
          Shows which items match now and what it would do to each. It changes and sends nothing.
        </p>
      )}
      {tested.state === "error" && (
        <p role="alert" className="text-sm text-status-danger">
          {tested.message}
        </p>
      )}
      {tested.state === "done" && (
        <>
          <p className="text-sm" role="status">
            {tested.out.matching === 0
              ? "No item matches now."
              : `${tested.out.matching} ${tested.out.matching === 1 ? "item matches" : "items match"} now.`}{" "}
            <span className="text-muted-foreground">Nothing was changed or sent.</span>
          </p>
          {tested.out.items.length > 0 && (
            <ul className="flex flex-col divide-y rounded-md border">
              {tested.out.items.map((i) => (
                <li
                  key={`${i.projectId}/${i.itemId}`}
                  className="flex flex-col gap-0.5 px-3 py-2 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-x-3">
                    <span className="min-w-0 flex-1 basis-40 truncate font-medium" title={i.label}>
                      {i.label}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      matched for {durationLabel(Math.round(i.matchedForMin))} ·{" "}
                      {i.due ? "due now" : `due ${agoLabel(i.dueAt, now)}`}
                    </span>
                  </div>
                  {i.wouldDo.map((w, n) => (
                    <span key={n} className="text-xs text-muted-foreground">
                      {w}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          )}
          {tested.out.matching > tested.out.items.length && (
            <p className="text-xs text-muted-foreground">
              Showing the first {tested.out.items.length}.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function Runs({ trigger, now }: { trigger: Trigger; now: number }) {
  const { load, retry } = useRuns(trigger);
  return (
    <section aria-labelledby="trigger-runs" className="flex flex-col gap-2">
      <h5 id="trigger-runs" className="text-sm font-medium">
        Runs
      </h5>
      <LoadBlock
        load={load.state === "ready" ? { state: "ready" } : load}
        what="the runs"
        onRetry={retry}
        skeleton={<Skeleton className="h-8 w-full" />}
      >
        {load.state === "ready" && load.value.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No runs yet. It runs when an item has matched for the set time.
          </p>
        )}
        {load.state === "ready" && load.value.length > 0 && (
          <ul className="flex flex-col divide-y divide-border rounded-md border">
            {load.value.map((r) => {
              const { label, tone, Icon } = OUTCOME[r.outcome];
              return (
                <li key={r.id} className="flex flex-col gap-1 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span
                      className={cn("flex shrink-0 items-center gap-1.5 text-sm font-medium", tone)}
                    >
                      <Icon className="size-3.5" aria-hidden />
                      {label}
                    </span>
                    <span className="min-w-0 flex-1 basis-40 truncate text-sm" title={r.itemLabel}>
                      {r.itemLabel}
                    </span>
                    <span className="shrink-0 text-sm text-muted-foreground" title={fullTime(r.at)}>
                      {agoLabel(r.at, now)}
                    </span>
                  </div>
                  {r.note && <p className="text-xs text-muted-foreground">{r.note}</p>}
                  {r.actions.map((a, i) => (
                    <p key={i} className="text-xs text-muted-foreground">
                      <span className="font-medium">{a.outcome}</span> · {a.note}
                    </p>
                  ))}
                </li>
              );
            })}
          </ul>
        )}
      </LoadBlock>
    </section>
  );
}
