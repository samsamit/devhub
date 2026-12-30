// The `sessions.new` view: an empty chat. It looks like a session (header,
// transcript area, composer at the bottom) so starting one is just writing the
// first message; the pane then shows the real session in place. The composer
// is the session composer, so /commands, @files, images and the model and
// effort pickers work here too. A project picker shows only when the view
// wasn't opened from a project.

import {
  focusPane,
  openSettings,
  openView,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
  useIds,
  useItem,
  type PaneId,
} from "@dev-hub/core/client";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  NativeSelect,
  NativeSelectOption,
  Skeleton,
} from "@dev-hub/core/ui";
import { useCallback, useMemo, useState } from "react";
import { Composer, type ComposerFile, type ComposerImage } from "./chat/index.ts";
import {
  errorText,
  loadCatalog,
  moveToGroup,
  projectNamesStore,
  searchFiles,
  startSession,
  useSessionsList,
} from "./data.ts";
import { runHubCommand, withHubCommands } from "./hub-commands.ts";
import { lastProject, pickProject, rememberProject } from "./last-project.ts";
import { ModelPicker, type ModelChoice } from "./ModelPicker.tsx";
import { nextInCycle, type PermissionMode } from "./permission-mode.ts";
import { PermissionPicker } from "./PermissionPicker.tsx";
import { useStartMode } from "./start-mode-data.ts";

export function NewSessionView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const load = useSessionsList();
  const projectIds = useIds(projectNamesStore);
  const [picked, setPicked] = useState(params.projectId ?? "");
  // Opened without a project ("New session"): the last one used, else the first.
  const [last] = useState(lastProject);
  const projectId = pickProject(projectIds, picked, last);
  // Only what the user picked goes to sessions.start, so DEV_HUB_MODEL still applies otherwise.
  const [choice, setChoice] = useState<Partial<ModelChoice>>({});
  // The user's start mode until they pick one for this session; unpicked, sessions.start
  // applies the start mode itself.
  const startMode = useStartMode();
  const [pickedMode, setPickedMode] = useState<PermissionMode>();
  const mode: PermissionMode =
    pickedMode ?? (startMode.state === "ready" ? startMode.mode : "default");
  const pickMode = (next: PermissionMode) => setPickedMode(next);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const commands = useCallback(
    () => loadCatalog(projectId).then((c) => withHubCommands(c.commands)),
    [projectId],
  );
  const runCommand = useCallback((text: string) => runHubCommand(text, projectId), [projectId]);
  const files = useCallback((query: string) => searchFiles(projectId, query), [projectId]);
  const scope = useMemo(() => (projectId ? { project: projectId } : {}), [projectId]);

  const start = (text: string, images: ComposerImage[], files: ComposerFile[] = []) => {
    // A session starts with a prompt; files go beside it (sessions.start).
    if (!projectId || (!text && (images.length === 0 || files.length > 0))) {
      setError(
        !projectId
          ? "Pick a project first."
          : files.length > 0
            ? "Write the first message to go with the files."
            : "Write the first message.",
      );
      return Promise.reject(new Error("not started"));
    }
    setBusy(true);
    setError(undefined);
    rememberProject(projectId);
    const groupId = params.groupId;
    return (
      startSession(projectId, text, {
        ...choice,
        ...(pickedMode ? { permissionMode: pickedMode } : {}),
        attachments: images,
        files,
      })
        // Opened from a group's menu: the new session goes in that group.
        .then((session) =>
          groupId
            ? moveToGroup(session.id, groupId).catch(() => session)
            : Promise.resolve(session),
        )
        .then((session) => {
          // In this form's place: going back leads to what was open before it (T-60).
          openView({ kind: "session", params: { id: session.id } }, pane, { replace: true });
          // The session's own composer takes over from this one.
          focusPane(pane);
        })
        .catch((e: unknown) => {
          setError(errorText(e));
          setBusy(false);
          throw e;
        })
    );
  };

  if (load.state === "loading" && projectIds.length === 0) {
    return (
      <div className="flex flex-col gap-3 p-4" aria-busy="true" aria-label="Loading projects">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }

  if (projectIds.length === 0) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyTitle>No projects yet</EmptyTitle>
          <EmptyDescription>A session runs in a project folder. Add one first.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            type="button"
            onClick={() => openSettings(SETTINGS_PROJECTS, SETTINGS_PROJECTS_ADD)}
          >
            Add a project folder
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">New session</span>
        {params.projectId && projectIds.includes(params.projectId) ? (
          <ProjectName id={params.projectId} />
        ) : (
          <NativeSelect
            aria-label="Project"
            size="sm"
            value={projectId}
            onChange={(e) => setPicked(e.target.value)}
          >
            {projectIds.map((id) => (
              <ProjectOption key={id} id={id} />
            ))}
          </NativeSelect>
        )}
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center px-4">
        <p className="max-w-sm text-center text-sm text-muted-foreground">
          {busy ? "Starting…" : "What should Claude do? Your first message starts the session."}
        </p>
      </div>
      <div className="mx-auto flex w-full max-w-content flex-col gap-2 px-4 pt-2 pb-4">
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <Composer
          label="First message"
          autoFocus
          onSend={start}
          files
          sending={busy}
          loadCommands={commands}
          runCommand={runCommand}
          searchFiles={files}
          scope={scope}
          onShiftTab={() => pickMode(nextInCycle(mode))}
          toolbar={
            <>
              <PermissionPicker mode={mode} onChange={pickMode} />
              <ModelPicker
                projectId={projectId}
                model={choice.model ?? null}
                effort={choice.effort ?? null}
                pane={pane}
                onChange={(patch) => setChoice((had) => ({ ...had, ...patch }))}
              />
            </>
          }
        />
      </div>
    </div>
  );
}

function ProjectName({ id }: { id: string }) {
  const name = useItem(projectNamesStore, id, (p) => p?.name);
  return <span className="truncate">{name ?? id}</span>;
}

function ProjectOption({ id }: { id: string }) {
  const name = useItem(projectNamesStore, id, (p) => p?.name);
  return <NativeSelectOption value={id}>{name ?? id}</NativeSelectOption>;
}
