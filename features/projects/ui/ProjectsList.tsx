// The projects in Settings (a part of the shell's Projects page): add a
// folder, see the list, edit a project's link (its name, its folder, whether
// it is hidden), remove one, and open its own settings on the shell's Project
// settings page (docs/specs/settings-projects.md). Hidden projects (dev-hub's
// own folders, or ones the user hid) fold under the list.

import {
  callVerb,
  openSettings,
  projectSettingsItem,
  SETTINGS_PROJECT_SETTINGS,
  SETTINGS_PROJECTS_ADD,
  useItem,
  useItemState,
  type SettingsPageProps,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  AlertTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Label,
  Skeleton,
  Switch,
} from "@dev-hub/core/ui";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderOpenIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import type { Project } from "../project.ts";
import { FolderBrowser } from "./FolderBrowser.tsx";
import { errorText, retryProjects, useProjectsLoad } from "./load.ts";
import { projectsStore as store } from "./store.ts";

/** The page's "add" item (from "Add a project folder" anywhere) puts focus in the folder field. */
export function ProjectsList({ item }: SettingsPageProps) {
  const load = useProjectsLoad();

  return (
    <section aria-label="Project folders" className="@container flex flex-col gap-6">
      <AddProjectForm focus={item === SETTINGS_PROJECTS_ADD} />
      {load.state === "loading" && <ListSkeleton />}
      {load.state === "error" && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't load projects</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{load.message}</span>
            <Button variant="outline" size="sm" onClick={retryProjects}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {load.state === "ready" && <ProjectList />}
    </section>
  );
}

function AddProjectForm({ focus }: { focus: boolean }) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [browsing, setBrowsing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) field.current?.focus();
  }, [focus]);

  const addFolder = async (folder: string) => {
    if (!folder.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const { project } = await callVerb<{ project: Project }>("projects.add", { path: folder });
      // Show it now; the socket's projects.added for it changes nothing.
      store.dispatch({ type: "projects.added", project });
      setPath("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void addFolder(path);
  };

  // A folder chosen in the browser shows in the field and is added at once;
  // an error (already a project) shows under the field as for a typed path.
  const choose = (folder: string) => {
    setBrowsing(false);
    setPath(folder);
    void addFolder(folder);
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Label htmlFor="project-path">Add a folder</Label>
      <p className="text-sm text-muted-foreground">
        Type or paste its path, or browse to it. dev-hub keeps the list; it never changes the
        folders.
      </p>
      <div className="flex flex-col gap-2 @md:flex-row">
        <Input
          id="project-path"
          ref={field}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="~/code/my-repo"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "project-path-error" : undefined}
          className="font-mono"
        />
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            className="flex-1 @md:flex-none"
            disabled={busy}
            onClick={() => setBrowsing(true)}
          >
            <FolderOpenIcon />
            Browse…
          </Button>
          <Button type="submit" className="flex-1 @md:flex-none" disabled={busy || !path.trim()}>
            {busy ? "Adding…" : "Add"}
          </Button>
        </div>
      </div>
      <FolderBrowser open={browsing} onOpenChange={setBrowsing} start={path} onChoose={choose} />
      {error && (
        <p id="project-path-error" role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading projects">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-14 w-full" />
      ))}
    </div>
  );
}

function ProjectList() {
  // The whole list, so a project hidden or shown again moves between the two (a short list
  // that changes rarely; each row still reads its own item).
  const { ids, items } = useItemState(store);
  const [showHidden, setShowHidden] = useState(false);
  const shown = ids.filter((id) => !items.get(id)?.hidden);
  const hidden = ids.filter((id) => items.get(id)?.hidden);
  if (shown.length === 0 && hidden.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderIcon />
          </EmptyMedia>
          <EmptyTitle>No projects yet</EmptyTitle>
          <EmptyDescription>
            Add a folder above, by its path or by browsing, to start working in it.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const count = `${hidden.length} hidden project${hidden.length === 1 ? "" : "s"}`;
  return (
    <div className="flex flex-col gap-3">
      {shown.length > 0 && <Rows ids={shown} />}
      {hidden.length > 0 && (
        <div className="flex flex-col items-start gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 text-muted-foreground"
            aria-expanded={showHidden}
            onClick={() => setShowHidden((v) => !v)}
          >
            {showHidden ? <ChevronDownIcon /> : <ChevronRightIcon />}
            {showHidden ? `Hide ${count}` : `Show ${count}`}
          </Button>
          {showHidden && (
            <>
              <p className="text-sm text-muted-foreground">
                Left out of the sidebar and the project pickers. dev-hub keeps some folders of its
                own here, such as the lead's.
              </p>
              <Rows ids={hidden} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Rows({ ids }: { ids: string[] }) {
  return (
    <ul className="flex w-full flex-col divide-y rounded-lg border">
      {ids.map((id) => (
        <ProjectRow key={id} id={id} />
      ))}
    </ul>
  );
}

function ProjectRow({ id }: { id: string }) {
  const project = useItem(store, id);
  if (!project) return null;
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium" title={project.name}>
          {project.name}
        </span>
        <span className="truncate font-mono text-xs text-muted-foreground" title={project.path}>
          {project.path}
        </span>
      </div>
      <Button
        variant="ghost"
        size="sm"
        aria-label={`Settings for ${project.name}`}
        onClick={() => openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(project.id))}
      >
        Settings
        <ChevronRightIcon />
      </Button>
      <EditProject project={project} />
      <RemoveProject project={project} />
    </li>
  );
}

/** The project's link to its folder: its name, the folder, and whether lists leave it out. */
function EditProject({ project }: { project: Project }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(project.name);
  const [path, setPath] = useState(project.path);
  const [hidden, setHidden] = useState(project.hidden);
  const [browsing, setBrowsing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const begin = (next: boolean) => {
    if (next) {
      setName(project.name);
      setPath(project.path);
      setHidden(project.hidden);
      setError(undefined);
    }
    setOpen(next);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const change = {
        ...(name.trim() !== project.name ? { name: name.trim() } : {}),
        ...(path.trim() !== project.path ? { path: path.trim() } : {}),
      };
      if (Object.keys(change).length > 0) {
        const { project: updated } = await callVerb<{ project: Project }>("projects.update", {
          id: project.id,
          ...change,
        });
        store.dispatch({ type: "projects.updated", project: updated });
      }
      if (hidden !== project.hidden) {
        const { project: updated } = await callVerb<{ project: Project }>("projects.setHidden", {
          id: project.id,
          hidden,
        });
        store.dispatch({ type: "projects.updated", project: updated });
      }
      setOpen(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && begin(next)}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Edit ${project.name}`}
        onClick={() => begin(true)}
      >
        <PencilIcon />
      </Button>
      <DialogContent>
        <form onSubmit={save} className="flex flex-col gap-6">
          <DialogHeader>
            <DialogTitle>Edit {project.name}</DialogTitle>
            <DialogDescription>
              What dev-hub calls the project and which folder it works in. Its sessions, tickets and
              settings stay with it.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
              <Input
                id={`${id}-name`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="off"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-path`}>Folder</FieldLabel>
              <div className="flex gap-2">
                <Input
                  id={`${id}-path`}
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                />
                <Button type="button" variant="outline" onClick={() => setBrowsing(true)}>
                  <FolderOpenIcon />
                  Browse…
                </Button>
              </div>
              <FieldDescription>
                Only a project with no sessions moves: Claude Code keeps their transcripts by
                folder. To work in another folder, add it as a project.
              </FieldDescription>
            </Field>
            <Field orientation="horizontal">
              <Switch id={`${id}-hidden`} checked={hidden} onCheckedChange={setHidden} />
              <FieldContent>
                <FieldLabel htmlFor={`${id}-hidden`}>Hidden</FieldLabel>
                <FieldDescription>
                  Leave it out of the sidebar and the project pickers.
                </FieldDescription>
              </FieldContent>
            </Field>
          </FieldGroup>
          <FolderBrowser
            open={browsing}
            onOpenChange={setBrowsing}
            start={path}
            onChoose={(folder) => {
              setBrowsing(false);
              setPath(folder);
            }}
          />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => begin(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !name.trim() || !path.trim()}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Remove, after a confirmation. */
function RemoveProject({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const confirm = async (event: MouseEvent) => {
    event.preventDefault(); // Keep the dialog open until the verb answers.
    setBusy(true);
    setError(undefined);
    try {
      await callVerb("projects.remove", { id: project.id });
      store.dispatch({ type: "projects.removed", id: project.id });
      setOpen(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setError(undefined);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={`Remove ${project.name}`}>
          <Trash2Icon />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {project.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            dev-hub forgets this project. The folder and its files stay on disk, and so do dev-hub's
            own files for it, such as its personal library: add the folder again later and they are
            back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={confirm}>
            {busy ? "Removing…" : "Remove"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
