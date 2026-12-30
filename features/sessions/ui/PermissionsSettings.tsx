// Settings → Permissions (docs/specs/start-mode.md, section 3): the mode new
// sessions start in when none is picked, the lead's and other agents' sessions
// included. Saved at once through sessions.setStartMode. Under it, resume after
// a restart (docs/specs/restart-resume.md 2), through sessions.setRestartResume.

import {
  Button,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
} from "@dev-hub/core/ui";
import { useState } from "react";
import { START_MODES, type StartMode } from "../chat.ts";
import { errorText } from "./data.ts";
import { MODE_INFO } from "./permission-mode.ts";
import { loadRestartResume, setRestartResume, useRestartResume } from "./restart-resume-data.ts";
import { loadStartMode, setStartMode, useStartMode } from "./start-mode-data.ts";

/** The permissions page in Settings. */
export const PERMISSIONS_SETTINGS = "sessions.permissions";

export function PermissionsSettings() {
  const load = useStartMode();
  const [error, setError] = useState<string>();
  if (load.state === "loading") return <Skeleton className="h-16 w-full" />;
  if (load.state === "error") {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm">
        <p className="text-status-danger">Couldn't read the start mode: {load.message}</p>
        <Button variant="outline" size="sm" onClick={() => void loadStartMode()}>
          Try again
        </Button>
      </div>
    );
  }
  const pick = (mode: StartMode) => {
    setError(undefined);
    setStartMode(mode).catch((e: unknown) => setError(errorText(e)));
  };
  return (
    <FieldGroup className="gap-5">
      <Field>
        <FieldContent>
          <FieldLabel htmlFor="start-mode">New sessions start in</FieldLabel>
          <FieldDescription>
            For sessions started without a mode picked, including those the lead, tickets and rooms
            start. An agent may keep messaging and stopping a session it started in auto. Sessions
            already running keep their mode.
          </FieldDescription>
        </FieldContent>
        <Select value={load.mode} onValueChange={(mode) => pick(mode as StartMode)}>
          <SelectTrigger id="start-mode" className="w-full @md:w-72">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {START_MODES.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {MODE_INFO[mode].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-sm text-muted-foreground">{MODE_INFO[load.mode].detail}</p>
        {load.mode === "auto" ? (
          <p className="text-sm text-muted-foreground">
            Auto mode's classifier reads the <code>autoMode</code> notes in your Claude settings.
            Keep notes about one repo in that repo's <code>.claude/settings.local.json</code>.
          </p>
        ) : null}
        {load.claudeDefault ? (
          <p className="text-sm text-muted-foreground">
            Claude Code's own default: {MODE_INFO[load.claudeDefault].label} (dev-hub doesn't use
            it).
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-status-danger">
            {error}
          </p>
        ) : null}
      </Field>
      <RestartResumeField />
    </FieldGroup>
  );
}

/** The switch for resuming, after a restart, the sessions it cut off. */
function RestartResumeField() {
  const load = useRestartResume();
  const [error, setError] = useState<string>();
  if (load.state === "loading") return null;
  if (load.state === "error") {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm">
        <p className="text-status-danger">
          Couldn't read whether work resumes after a restart: {load.message}
        </p>
        <Button variant="outline" size="sm" onClick={() => void loadRestartResume()}>
          Try again
        </Button>
      </div>
    );
  }
  const flip = (on: boolean) => {
    setError(undefined);
    setRestartResume(on).catch((e: unknown) => setError(errorText(e)));
  };
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor="restart-resume">Resume work after a restart</FieldLabel>
        <FieldDescription>
          When dev-hub restarts, sessions it cut off in the middle of a turn, or while they waited
          for you, go on by themselves, three at a time. Sessions you stopped stay stopped.
        </FieldDescription>
        {error ? (
          <p role="alert" className="text-sm text-status-danger">
            {error}
          </p>
        ) : null}
      </FieldContent>
      <Switch id="restart-resume" checked={load.on} onCheckedChange={flip} />
    </Field>
  );
}
