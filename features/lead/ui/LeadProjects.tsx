// The lead's projects on its Settings page: tick the ones it may see. Each change
// is saved at once (lead.setVisible) and applies to the lead's next tool call.

import {
  callVerb,
  errorText,
  openSettings,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@dev-hub/core/ui";
import { useEffect, useState } from "react";
import { useLead, type LeadState } from "./data.ts";

export function LeadProjects() {
  const { load, reload } = useLead();
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-label="Loading the projects">
        <Skeleton className="h-5 w-56" />
        <Skeleton className="h-5 w-48" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load the projects</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={reload}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return <ProjectChecklist data={load.data} />;
}

function ProjectChecklist({ data }: { data: LeadState }) {
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  // Shown at once; the hub's lead.visibleChanged brings the saved list.
  const [ticked, setTicked] = useState<string[] | null>(null);
  // Fresh data from the hub (this save, another window, a removed project) wins.
  useEffect(() => setTicked(null), [data]);
  const current = ticked ?? data.projectIds;

  if (data.candidates.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No projects yet</EmptyTitle>
          <EmptyDescription>Add a project folder, then tick it here.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => openSettings(SETTINGS_PROJECTS, SETTINGS_PROJECTS_ADD)}>
            Add a project folder
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const toggle = async (id: string, on: boolean) => {
    const known = new Set(data.candidates.map((p) => p.id));
    const kept = current.filter((p) => p !== id && known.has(p));
    const next = on ? [...kept, id] : kept;
    setTicked(next);
    setSaving(true);
    setError(undefined);
    try {
      await callVerb("lead.setVisible", { projectIds: next });
    } catch (e) {
      setError(errorText(e));
      setTicked(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't save</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <FieldGroup className="gap-3" aria-busy={saving}>
        {data.candidates.map((p) => (
          <Field key={p.id} orientation="horizontal">
            <Checkbox
              id={`lead-sees-${p.id}`}
              checked={current.includes(p.id)}
              onCheckedChange={(v) => void toggle(p.id, v === true)}
            />
            <FieldContent className="min-w-0">
              <FieldLabel htmlFor={`lead-sees-${p.id}`}>{p.name}</FieldLabel>
              <Tooltip>
                <TooltipTrigger asChild>
                  <FieldDescription className="truncate">{p.path}</FieldDescription>
                </TooltipTrigger>
                <TooltipContent>{p.path}</TooltipContent>
              </Tooltip>
            </FieldContent>
          </Field>
        ))}
      </FieldGroup>
    </div>
  );
}
