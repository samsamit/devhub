// What the Schedules page's parts share: the page's id and items, a
// schedule's actions (one list for a row's menu and a schedule's own "…"),
// the delete confirmation (hosted once, in the background), and how a run's
// outcome and a permission mode read. A label always goes with a tone; colour
// is never the only signal (dev-hub-ui rule 5).

import { errorText, getSettings, observable, openSettings } from "@dev-hub/core/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Spinner,
  type RowAction,
} from "@dev-hub/core/ui";
import {
  CalendarClockIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  CircleXIcon,
  HourglassIcon,
  MoonIcon,
  PlayIcon,
  PowerIcon,
  PowerOffIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import type { Outcome, PermissionMode, Schedule } from "../contract.ts";
import { deleteSchedule, runSchedule, switchSchedule } from "./data.ts";

/** The schedules' page in Settings; its item is a schedule's id, or `NEW_SCHEDULE`. */
export const SCHEDULES_SETTINGS = "schedules";
/** The page's item for the form of a new schedule. */
export const NEW_SCHEDULE = "new";

/** How each permission mode reads, in the sessions picker's words. */
export const MODE_INFO: Record<PermissionMode, { label: string; detail: string }> = {
  default: {
    label: "Ask before edits",
    detail: "A run stops at the first edit or command that needs your OK, and waits for you.",
  },
  plan: { label: "Plan only", detail: "A run reads and plans; it changes nothing." },
  acceptEdits: {
    label: "Accept edits",
    detail: "A run edits files without asking; it still stops for other commands.",
  },
  auto: {
    label: "Auto",
    detail: "A classifier approves or refuses each step; it asks when unsure.",
  },
  dontAsk: { label: "Don't ask", detail: "A run never asks: what isn't pre-allowed is refused." },
  bypassPermissions: {
    label: "Bypass permissions",
    detail: "A run does everything without asking. Risky.",
  },
};

export const OUTCOME: Record<Outcome, { label: string; tone: string; Icon: LucideIcon }> = {
  started: { label: "Started", tone: "text-status-success", Icon: CircleCheckIcon },
  skipped: { label: "Skipped", tone: "text-muted-foreground", Icon: CircleSlashIcon },
  missed: { label: "Missed", tone: "text-status-warning", Icon: MoonIcon },
  waiting: {
    label: "Waiting for the usage limit",
    tone: "text-status-waiting",
    Icon: HourglassIcon,
  },
  failed: { label: "Failed", tone: "text-status-danger", Icon: CircleXIcon },
};

/** Reports an action's failure where the caller shows it. */
export type Run = (action: Promise<unknown>) => void;

/** A schedule's actions: `open` adds Open and Run now (a row's menu; a schedule's own page has them in view). */
export function scheduleActions(
  schedule: Schedule,
  { open, run }: { open: boolean; run: Run },
): RowAction[] {
  return [
    ...(open
      ? ([
          {
            type: "item",
            label: "Open",
            icon: CalendarClockIcon,
            onSelect: () => openSettings(SCHEDULES_SETTINGS, schedule.id),
          },
          {
            type: "item",
            label: "Run now",
            icon: PlayIcon,
            onSelect: () => run(runSchedule(schedule)),
          },
        ] satisfies RowAction[])
      : []),
    {
      type: "item",
      label: schedule.on ? "Switch off" : "Switch on",
      icon: schedule.on ? PowerOffIcon : PowerIcon,
      onSelect: () => run(switchSchedule(schedule, !schedule.on)),
    },
    { type: "separator" },
    {
      type: "item",
      label: "Delete…",
      icon: Trash2Icon,
      destructive: true,
      afterClose: true,
      onSelect: () => deleting.set(schedule),
    },
  ];
}

/** The schedule whose delete confirmation is open. */
const deleting = observable<Schedule | null>(null);

/** The delete confirmation (dev-hub-ui rule 7), rendered once by the shell. */
export function ScheduleDialogs() {
  const schedule = useSyncExternalStore(deleting.subscribe, deleting.get);
  return schedule ? <DeleteDialog key={schedule.id} schedule={schedule} /> : null;
}

function DeleteDialog({ schedule }: { schedule: Schedule }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const close = () => deleting.set(null);
  const remove = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await deleteSchedule(schedule);
      // Deleted from its own page: back to the list.
      const shown = getSettings();
      if (shown.open && shown.page === SCHEDULES_SETTINGS && shown.item === schedule.id) {
        openSettings(SCHEDULES_SETTINGS, undefined, { discard: true });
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
          <AlertDialogTitle>Delete “{schedule.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The schedule and its list of past runs go. The sessions it started stay in the Sessions
            list. To pause it instead, switch it off. This can't be undone.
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
            Delete schedule
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
