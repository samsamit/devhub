// Copying or moving a skill or agent between the common library, the
// project's personal library and the project's .claude (library.copy,
// library.move). The copy stands alone; a move deletes the original. The verb
// checks it; a refusal (a name the destination has, a field only the user may
// add) shows in the dialog.

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
} from "@dev-hub/core/ui";
import { useState, type FormEvent } from "react";
import { useAction } from "./load.ts";
import { inProject, PLACE_LABEL, type Place } from "./format.ts";
import { chooseProject } from "./project-choice.ts";
import type { HarnessFile } from "./types.ts";

type Project = { id: string; name: string; path: string };

/** An item to copy: its harness.list entry, the name the verb takes and where it is. */
export type CopyTarget = { file: HarnessFile; name: string; from: Place };

const PLACES: Place[] = ["project", "personal", "library"];

const FROM: Record<Place, string> = {
  library: "the library",
  personal: "the project library",
  project: "the project's .claude",
};

/** What a copy in `to` is, for the line under the choice. */
function savedAs(to: Place, kind: string, name: string): string {
  const rel = kind === "skill" ? `skills/${name}/ (the whole folder)` : `agents/${name}.md`;
  if (to === "project") return `Saved as .claude/${rel}: the project's own file, to commit.`;
  if (to === "personal") {
    return `Saved in the project's personal library as ${rel}: only this project's sessions see it, and it stays out of the repo.`;
  }
  return `Saved in the library as ${rel}: every session dev-hub starts sees it.`;
}

export function CopyDialog({
  target,
  projects,
  projectId,
  places,
  onClose,
  onCopied,
}: {
  /** The item to copy; null keeps the dialog closed. */
  target: CopyTarget | null;
  projects: Project[];
  /** The project the view shows, offered first. */
  projectId: string;
  /** The libraries that are loaded, so they can take a copy. */
  places: { library: boolean; personal: boolean };
  onClose: () => void;
  onCopied: (projectId: string, file: HarnessFile) => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        {target && (
          <CopyForm
            key={target.file.path}
            target={target}
            projects={projects}
            projectId={projectId}
            places={places}
            onClose={onClose}
            onCopied={onCopied}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CopyForm({
  target,
  projects,
  projectId,
  places,
  onClose,
  onCopied,
}: {
  target: CopyTarget;
  projects: Project[];
  projectId: string;
  places: { library: boolean; personal: boolean };
  onClose: () => void;
  onCopied: (projectId: string, file: HarnessFile) => void;
}) {
  const { file, name, from } = target;
  const choices = PLACES.filter((p) => p !== from && (p === "project" || places[p]));
  const [to, setTo] = useState<Place>(choices[0] ?? "project");
  const [into, setInto] = useState(() =>
    chooseProject(
      projects.map((p) => p.id),
      projectId,
    ),
  );
  // A library item can go into any project; the others stay within the project shown.
  const picksProject = from === "library" && to !== "library";
  const project = picksProject ? into : projectId;
  // A refusal is for the place it was given; choosing another clears it.
  const { busy, error, run, clear } = useAction();
  const [moving, setMoving] = useState(false);

  const send = async (move: boolean) => {
    setMoving(move);
    const result = await run<{ file: HarnessFile }>(move ? "library.move" : "library.copy", {
      projectId: project,
      kind: file.kind,
      name,
      from,
      to,
    });
    if (result) onCopied(project, result.file);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(false);
  };

  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Copy or move {name}</DialogTitle>
        <DialogDescription>
          A copy stands alone from then on. Moving deletes the original from {FROM[from]}.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="harness-copy-to">To</FieldLabel>
          <NativeSelect
            id="harness-copy-to"
            value={to}
            onChange={(e) => {
              setTo(e.target.value as Place);
              clear();
            }}
          >
            {choices.map((p) => (
              <NativeSelectOption key={p} value={p}>
                {PLACE_LABEL[p]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldDescription className="break-words">
            {savedAs(to, file.kind, name)}
          </FieldDescription>
        </Field>
        {picksProject && (
          <Field>
            <FieldLabel htmlFor="harness-copy-project">Project</FieldLabel>
            <NativeSelect
              id="harness-copy-project"
              value={into}
              onChange={(e) => {
                setInto(e.target.value);
                clear();
              }}
            >
              {projects.map((p) => (
                <NativeSelectOption key={p.id} value={p.id}>
                  {p.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        )}
        {error && <ShortError message={error} project={projects.find((p) => p.id === project)} />}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy || !project || error !== undefined}
          onClick={() => void send(true)}
        >
          {busy && moving ? "Moving…" : "Move"}
        </Button>
        <Button type="submit" disabled={busy || !project || error !== undefined}>
          {busy && !moving ? "Copying…" : "Copy"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A refusal naming a file in the project by its project-relative path; the full one on hover. */
function ShortError({ message, project }: { message: string; project: Project | undefined }) {
  const short = project ? inProject(message, project) : message;
  return (
    <FieldError className="break-words" title={short === message ? undefined : message}>
      {short}
    </FieldError>
  );
}
