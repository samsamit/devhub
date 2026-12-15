// What the Triggers page's parts share: the page's id, a run's outcome and an
// action's class as label plus tone (colour is never the only signal), a
// trigger's actions (one list for a row's menu and a trigger's own "…"), and
// the two confirmations hosted once in the background: the delete (dev-hub-ui
// rule 7) and the switch-on, which shows what the person is about to approve.

import { errorText, getSettings, observable, openSettings } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Skeleton,
  Spinner,
  type RowAction,
} from "@dev-hub/core/ui";
import {
  CircleCheckIcon,
  CircleSlashIcon,
  CircleXIcon,
  GaugeIcon,
  HourglassIcon,
  PlayIcon,
  PowerIcon,
  PowerOffIcon,
  RepeatIcon,
  ShieldAlertIcon,
  SplitIcon,
  Trash2Icon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import type { ActionClass, RunOutcome, Trigger } from "../contract.ts";
import { asSentence, diffOf, sentenceOf, type DiffRow } from "./apply.ts";
import {
  deleteTrigger,
  getTrigger,
  projectNameOf,
  switchOff,
  switchOn,
  testTrigger,
  useTrigger,
  useVerbLoad,
  type GetOut,
  type TestOut,
} from "./data.ts";

/** The triggers' page in Settings; its item is `readItem`'s. */
export const TRIGGERS_SETTINGS = "triggers";
/** The schedules' page, which this one points to and which points back (features only share ids). */
export const SCHEDULES_SETTINGS = "schedules";

export const OUTCOME: Record<RunOutcome, { label: string; tone: string; Icon: LucideIcon }> = {
  done: { label: "Done", tone: "text-status-success", Icon: CircleCheckIcon },
  partial: { label: "Partly done", tone: "text-status-warning", Icon: SplitIcon },
  pending: { label: "Waiting to retry", tone: "text-status-waiting", Icon: HourglassIcon },
  limited: { label: "Paced", tone: "text-muted-foreground", Icon: GaugeIcon },
  skipped: { label: "Skipped", tone: "text-muted-foreground", Icon: CircleSlashIcon },
  waiting: { label: "Waiting", tone: "text-status-waiting", Icon: HourglassIcon },
  failed: { label: "Failed", tone: "text-status-danger", Icon: CircleXIcon },
  changed: { label: "Changed", tone: "text-status-warning", Icon: ShieldAlertIcon },
  looped: { label: "Looped", tone: "text-status-danger", Icon: RepeatIcon },
};

const CLASS_INFO: Record<ActionClass, { label: string; tone: string; detail: string }> = {
  safe: {
    label: "Safe",
    tone: "bg-status-success-soft text-status-success",
    detail: "It only tells someone.",
  },
  changes: {
    label: "Changes things",
    tone: "bg-status-warning-soft text-status-warning",
    detail: "It changes something, which can be undone.",
  },
  yours: {
    label: "Yours only",
    tone: "bg-status-danger-soft text-status-danger",
    detail: "Only you may switch on a trigger that does this (a job in a looser mode).",
  },
};

export function ClassBadge({ value }: { value: ActionClass }) {
  const { label, tone, detail } = CLASS_INFO[value];
  return (
    <Badge variant="outline" className={tone} title={detail}>
      {label}
    </Badge>
  );
}

/** Reports an action's failure where the caller shows it. */
export type Run = (action: Promise<unknown>) => void;

/** What a trigger asked to be tested on opening its page: the page runs it once. */
export const testRequest = observable<string | null>(null);

/** The trigger whose switch-on or delete confirmation is open. */
const switching = observable<Trigger | null>(null);
const deleting = observable<Trigger | null>(null);

/** Switching on asks first (it approves what the trigger does); off goes straight. */
export function switchTo(trigger: Trigger, on: boolean, run: Run) {
  if (on) switching.set(trigger);
  else run(switchOff(trigger));
}

export const stateText = (t: Trigger) =>
  t.state === "paused"
    ? `Paused: ${asSentence(t.pausedReason ?? "it stopped")}`
    : t.state === "on"
      ? "On"
      : "Off";

/**
 * A trigger's actions: `open` adds Open and Test (a row's menu; a trigger's own page has them in
 * view). With `dirty` (unsaved edits) switching on is left out: it would approve the saved version.
 */
export function triggerActions(
  trigger: Trigger,
  { open, run, dirty = false }: { open: boolean; run: Run; dirty?: boolean },
) {
  const items: RowAction[] = [];
  if (open) {
    items.push(
      {
        type: "item",
        label: "Open",
        icon: ZapIcon,
        onSelect: () => openSettings(TRIGGERS_SETTINGS, trigger.id),
      },
      {
        type: "item",
        label: "Test",
        icon: PlayIcon,
        onSelect: () => {
          testRequest.set(trigger.id);
          openSettings(TRIGGERS_SETTINGS, trigger.id);
        },
      },
    );
  }
  const on = trigger.state === "on";
  if (on || !dirty) {
    items.push({
      type: "item",
      label: on ? "Switch off" : "Switch on…",
      icon: on ? PowerOffIcon : PowerIcon,
      afterClose: !on,
      onSelect: () => switchTo(trigger, !on, run),
    });
  }
  items.push(
    { type: "separator" },
    {
      type: "item",
      label: "Delete…",
      icon: Trash2Icon,
      destructive: true,
      afterClose: true,
      onSelect: () => deleting.set(trigger),
    },
  );
  return items;
}

/** The two confirmations, rendered once by the shell. */
export function TriggerDialogs() {
  const del = useSyncExternalStore(deleting.subscribe, deleting.get);
  const on = useSyncExternalStore(switching.subscribe, switching.get);
  return (
    <>
      {del ? <DeleteDialog key={del.id} trigger={del} /> : null}
      {on ? <SwitchOnDialog key={on.id} trigger={on} /> : null}
    </>
  );
}

function DeleteDialog({ trigger }: { trigger: Trigger }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const close = () => deleting.set(null);
  const remove = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await deleteTrigger(trigger);
      // Deleted from its own page: back to the list.
      const shown = getSettings();
      if (shown.open && shown.page === TRIGGERS_SETTINGS && shown.item === trigger.id) {
        openSettings(TRIGGERS_SETTINGS, undefined, { discard: true });
      }
      close();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <AlertDialog open onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{trigger.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The trigger, its runs and what it told you go. What it already did stays. To stop it for
            a while instead, switch it off. This can't be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-status-danger">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(e) => {
              e.preventDefault();
              void remove();
            }}
          >
            {busy && <Spinner />}
            Delete trigger
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The skeleton while something loads, its error with a retry when it failed, else the content. */
export function LoadBlock(props: {
  load: { state: "loading" } | { state: "error"; message: string } | { state: "ready" };
  what: string;
  onRetry: () => void;
  skeleton?: ReactNode;
  children: ReactNode;
}) {
  const { load } = props;
  if (load.state === "loading") {
    return (
      props.skeleton ?? <Skeleton className="h-14 w-full" aria-label={`Loading ${props.what}`} />
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load {props.what}</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={props.onRetry}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return props.children;
}

type Shown = { got: GetOut; test: TestOut };

/**
 * What the person is shown before approving, read from the server and not from
 * the store: `get` first, then `test`, and only if both saw the same meanings.
 */
function useShown(trigger: Trigger) {
  return useVerbLoad<Shown>(async () => {
    const got = await getTrigger(trigger);
    const test = await testTrigger(trigger);
    if (test.meaningsHash !== got.meaningsHash) {
      throw new Error("It changed while it was being read. Try again.");
    }
    return { got, test };
  }, [trigger.id, trigger.projectId]);
}

function DiffList({ rows }: { rows: DiffRow[] }) {
  return (
    <dl className="flex flex-col divide-y rounded-md border text-sm">
      {rows.map((r) => (
        <div key={r.part} className="flex gap-3 px-3 py-1.5">
          <dt className="w-24 shrink-0 text-xs text-muted-foreground">{r.part}</dt>
          <dd className="flex min-w-0 flex-1 flex-col gap-0.5">
            {r.was && r.was.length > 0 && (
              <span className="text-muted-foreground line-through">{r.was.join("; ")}</span>
            )}
            <span>{r.now.length > 0 ? r.now.join("; ") : "none"}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function SwitchOnDialog({ trigger }: { trigger: Trigger }) {
  const { load, retry } = useShown(trigger);
  const live = useTrigger(trigger.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const close = () => switching.set(null);
  const ready = load.state === "ready" ? load.value : null;
  const shown = ready?.got.trigger;
  // The trigger moved on after the dialog read it: what is shown is not what would be approved.
  const stale = !!shown && !!live && live.definitionHash !== shown.definitionHash;
  const reload = () => {
    setError(undefined);
    retry();
  };
  const approve = async () => {
    if (!ready) return;
    setBusy(true);
    setError(undefined);
    try {
      await switchOn(trigger, {
        hash: ready.got.trigger.definitionHash,
        meaningsHash: ready.got.meaningsHash,
      });
      close();
    } catch (e) {
      // A refusal (the trigger or what its conditions mean changed since it was shown) stays on screen.
      setError(errorText(e));
      setBusy(false);
    }
  };
  const rows = ready
    ? diffOf(ready.got.approvedDefinition, ready.got.definition, ready.got.changes, projectNameOf)
    : [];
  const target = shown ?? trigger;
  return (
    <AlertDialog open onOpenChange={(open) => !open && close()}>
      <AlertDialogContent className="sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>Switch on “{trigger.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            {sentenceOf(target, undefined, projectNameOf(target.projectId))} It acts for you, with
            only the actions below.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <LoadBlock
          load={load.state === "ready" ? { state: "ready" } : load}
          what="the trigger"
          onRetry={retry}
        >
          {ready && (
            <div className="flex flex-col gap-3 text-sm">
              {ready.got.trigger.state === "paused" && (
                <Alert>
                  <AlertDescription>
                    Paused: {asSentence(ready.got.trigger.pausedReason ?? "it stopped")} Switching
                    it on confirms what it is now.
                  </AlertDescription>
                </Alert>
              )}
              <section className="flex flex-col gap-1.5">
                <h5 className="text-xs font-medium">
                  {!ready.got.approvedDefinition
                    ? "You haven't approved this one yet"
                    : rows.length > 0
                      ? "Changed since you last approved it"
                      : "The same as you last approved it"}
                </h5>
                {rows.length > 0 && <DiffList rows={rows} />}
                <p className="text-xs text-muted-foreground">
                  What its conditions mean in each project is approved too; a change there pauses
                  it.
                </p>
              </section>
              <p>
                {ready.test.matching === 0
                  ? "No item matches now."
                  : `${ready.test.matching} ${ready.test.matching === 1 ? "item matches" : "items match"} now, and it acts on ${ready.test.matching === 1 ? "it" : "them"}, paced. See which with Test on its page.`}
              </p>
            </div>
          )}
        </LoadBlock>
        {(error || stale) && (
          <Alert variant="destructive" role="alert">
            <AlertDescription className="flex flex-col items-start gap-2">
              <span>{error ?? "This changed since it opened."}</span>
              <Button variant="outline" size="sm" onClick={reload}>
                Show it as it is now
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy || !ready || stale || !!error}
            onClick={(e) => {
              e.preventDefault();
              void approve();
            }}
          >
            {busy && <Spinner />}
            Approve and switch on
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
