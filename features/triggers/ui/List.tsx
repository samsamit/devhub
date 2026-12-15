// The list of triggers, one row each, shared by the Settings page (every
// trigger) and the Project settings part (one project's). Each row subscribes
// to its own trigger (D13); a row's switch switches off at once and asks
// before it approves (parts.tsx).

import { errorText, openSettings } from "@dev-hub/core/client";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  RowMenus,
  Switch,
  cn,
} from "@dev-hub/core/ui";
import { ChevronDownIcon, PlusIcon, ZapIcon } from "lucide-react";
import { useState } from "react";
import { agoLabel, newItem, sentenceOf } from "./apply.ts";
import { useCatalogue, useNow, useProjectName, useTrigger, useTriggerIds } from "./data.ts";
import {
  OUTCOME,
  SCHEDULES_SETTINGS,
  stateText,
  switchTo,
  triggerActions,
  TRIGGERS_SETTINGS,
  type Run,
} from "./parts.tsx";

/** Every trigger (or one project's), and the way to a new one. */
export function TriggerList({ project }: { project?: string }) {
  const ids = useTriggerIds(project);
  const [error, setError] = useState<string>();
  const run: Run = (action) => {
    setError(undefined);
    action.catch((e: unknown) => setError(errorText(e)));
  };
  const catalogue = useCatalogue(project ?? null);
  const presets = catalogue.state === "ready" ? catalogue.value.presets : [];
  const create = (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" onClick={() => openSettings(TRIGGERS_SETTINGS, newItem({ project }))}>
        <PlusIcon />
        New trigger
      </Button>
      {presets.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline">
              From a preset
              <ChevronDownIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {presets.map((p) => (
              <DropdownMenuItem
                key={p.id}
                title={p.description}
                onSelect={() => openSettings(TRIGGERS_SETTINGS, newItem({ project, preset: p.id }))}
              >
                {p.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
  if (ids.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ZapIcon />
          </EmptyMedia>
          <EmptyTitle>No triggers yet</EmptyTitle>
          <EmptyDescription>
            A trigger acts on items by itself: when a ticket has matched your conditions for a set
            time, dev-hub stops its sessions, comments or tells you. Each starts off; you test it,
            then switch it on.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>{create}</EmptyContent>
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {create}
      {error && (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      )}
      <ul className="flex flex-col divide-y rounded-lg border">
        {ids.map((id) => (
          <TriggerRow key={id} id={id} run={run} />
        ))}
      </ul>
    </div>
  );
}

/** The pointer to Schedules, which start work on a time (spec 16). */
export function SchedulesLink() {
  return (
    <p className="text-sm text-muted-foreground">
      To start work on a time, use{" "}
      <Button
        variant="link"
        className="h-auto p-0 text-sm"
        onClick={() => openSettings(SCHEDULES_SETTINGS)}
      >
        Schedules
      </Button>
      .
    </p>
  );
}

function TriggerRow({ id, run }: { id: string; run: Run }) {
  const trigger = useTrigger(id);
  const projectName = useProjectName(trigger?.projectId ?? "");
  const now = useNow();
  if (!trigger) return null;
  const scope = trigger.projectId === null ? "All projects" : (projectName ?? "A removed project");
  const sentence = sentenceOf(trigger);
  const last = trigger.lastRun;
  const lastRun = last
    ? `Last run: ${OUTCOME[last.outcome].label.toLowerCase()} ${agoLabel(last.at, now)}`
    : "Never run";
  const paused = trigger.state === "paused";
  return (
    <li>
      <RowMenus
        label={trigger.name}
        actions={() => triggerActions(trigger, { open: true, run })}
        className="gap-2 py-1.5 pr-2 pl-1"
      >
        <Button
          variant="ghost"
          className="h-auto min-w-0 flex-1 justify-start gap-3 px-2 py-1.5 font-normal"
          aria-label={trigger.name}
          aria-describedby={`trigger-about-${id}`}
          title={`${trigger.name}\n${sentence}`}
          onClick={() => openSettings(TRIGGERS_SETTINGS, id)}
        >
          <span id={`trigger-about-${id}`} className="flex min-w-0 flex-1 flex-col text-start">
            <span
              className={cn(
                "truncate font-medium",
                trigger.state === "off" && "text-muted-foreground",
              )}
            >
              {trigger.name}
            </span>
            <span className="truncate text-xs text-muted-foreground">{sentence}</span>
            {/* The pause's reason is what the person acts on: it wraps, never cut off. */}
            <span className="flex min-w-0 flex-wrap gap-x-1 text-xs text-muted-foreground">
              <span className="shrink-0">{scope}</span>
              <span aria-hidden>·</span>
              <span
                className={cn("min-w-0", !paused && "truncate", paused && "text-status-warning")}
              >
                {paused ? stateText(trigger) : lastRun}
              </span>
            </span>
          </span>
        </Button>
        <Switch
          aria-label={`${trigger.name}: on`}
          checked={trigger.state === "on"}
          onCheckedChange={(on) => switchTo(trigger, on, run)}
        />
      </RowMenus>
    </li>
  );
}
