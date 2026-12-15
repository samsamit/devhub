// Schedules in the shell: their page in Settings (the list, the form for a
// new one, and one schedule with its past runs), the delete confirmation
// (hosted once, in the background) and a palette command for New schedule.
// Their runs are sessions and show under Sessions.

import { defineFeatureUi, openSettings, SETTINGS_GROUPS } from "@dev-hub/core/client";
import { CalendarClockIcon } from "lucide-react";
import type { Schedule } from "../contract.ts";
import { proposeEdit } from "./apply.ts";
import { NEW_SCHEDULE, ScheduleDialogs, SCHEDULES_SETTINGS } from "./parts.tsx";
import { SchedulesSettings } from "./SchedulesSettings.tsx";

export default defineFeatureUi({
  settings: [
    {
      id: SCHEDULES_SETTINGS,
      title: "Schedules",
      description:
        "Prompts on a time rule: each starts a new session in its project when it is due. Their sessions show under Sessions.",
      group: SETTINGS_GROUPS.work,
      order: 130,
      icon: CalendarClockIcon,
      keywords: ["cron", "timer", "recurring", "nightly", "prompt"],
      Page: SchedulesSettings,
    },
  ],
  commands: [
    {
      id: "schedules.new",
      title: "New schedule",
      group: "Schedules",
      order: 30,
      keywords: ["cron", "timer", "recurring", "nightly", "prompt"],
      run: () => openSettings(SCHEDULES_SETTINGS, NEW_SCHEDULE),
    },
  ],
  background: [ScheduleDialogs],
  // A setting proposal's Edit: the schedule's form, with the proposed values in it.
  proposalEditors: [
    {
      verb: "schedules.update",
      open: (input) => {
        const { scheduleId, name, prompt, rule, permissionMode } = input as Partial<Schedule> & {
          scheduleId: string;
        };
        const patch = Object.fromEntries(
          Object.entries({ name, prompt, rule, permissionMode }).filter(([, v]) => v !== undefined),
        ) as Partial<Schedule>;
        proposeEdit(scheduleId, patch);
        openSettings(SCHEDULES_SETTINGS, scheduleId);
      },
    },
  ],
});
