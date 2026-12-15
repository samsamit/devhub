// The lead's notes in Settings (T-40), at two levels: its general notes on its
// own page (every lead chat starts with them in its system prompt), and one
// project's notes as a part of that project's settings (the lead reads them
// before acting there). Read and edit them here (lead.notes / lead.setNotes,
// lead.projectNotes / lead.setProjectNotes); they follow their events, so the
// lead's own writes show at once, with when and by whom.

import {
  errorText,
  openSettings,
  useUnsavedSettings,
  type ProjectSettingsPartProps,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldDescription,
  FieldLabel,
  Skeleton,
  Spinner,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from "@dev-hub/core/ui";
import { useEffect, useState } from "react";
import {
  LEAD_SETTINGS,
  NOTES_MAX_BYTES,
  NOTES_MAX_LINES,
  notesSize,
  saveLeadNotes,
  useLeadNotes,
  useLeadSees,
  type Notes,
} from "./data.ts";

const fullTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The lead's general notes, on its Settings page. */
export function LeadNotes() {
  return (
    <NotesPanel
      id="lead-notes"
      label="General notes"
      placeholder="No notes yet. The lead adds how it works with you as things happen; you can write your own."
    />
  );
}

/** One project's lead notes, a part of that project's settings. */
export function ProjectLeadNotes({ project }: ProjectSettingsPartProps) {
  const sees = useLeadSees(project);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        What the lead keeps about this project: its conventions, rules, decisions, work in flight
        and what waits for you. The lead reads them before it acts here; its general notes are on
        the Lead page.
      </p>
      {sees === false && (
        <Alert>
          <AlertTitle>The lead doesn't see this project</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>It can't read these notes until you tick the project for it.</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => openSettings(LEAD_SETTINGS, "projects")}
            >
              Choose the projects it sees
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {/* Keyed by project: switching project starts a fresh editor. */}
      <NotesPanel
        key={project}
        projectId={project}
        id={`lead-project-notes-${project}`}
        label="This project's notes"
        placeholder="No notes for this project yet. The lead adds them as it works here; you can write your own."
      />
    </div>
  );
}

function NotesPanel(props: { projectId?: string; id: string; label: string; placeholder: string }) {
  const { load, reload } = useLeadNotes(props.projectId);
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-label="Loading the notes">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load the notes</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={reload}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return <NotesEditor notes={load.notes} {...props} />;
}

function NotesEditor({
  notes,
  projectId,
  id,
  label,
  placeholder,
}: {
  notes: Notes;
  projectId?: string;
  id: string;
  label: string;
  placeholder: string;
}) {
  const [draft, setDraft] = useState(notes.text);
  /** The notes the draft started from: a newer save (the lead's) shows beside an edit. */
  const [base, setBase] = useState(notes);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = draft !== base.text;
  useUnsavedSettings(dirty);
  // A save of the draft itself (its own event, which may beat the answer) is no conflict.
  const changedElsewhere = notes !== base && notes.text !== base.text && notes.text !== draft;

  // Untouched, the editor follows every save; with an edit under way it keeps the edit.
  useEffect(() => {
    if (!dirty) {
      setDraft(notes.text);
      setBase(notes);
    }
  }, [notes, dirty]);

  const size = notesSize(draft);
  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const saved = await saveLeadNotes(draft, projectId);
      setBase(saved);
      setDraft(saved.text);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const takeTheirs = () => {
    setDraft(notes.text);
    setBase(notes);
  };

  return (
    <div className="flex flex-col gap-4">
      {changedElsewhere && dirty && (
        <Alert>
          <AlertTitle>The notes changed while you edited</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>Saving keeps your version and replaces the newer one.</span>
            <Button variant="outline" size="sm" onClick={takeTheirs}>
              Load the newer notes
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <Field>
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <LastChanged at={base.at} by={base.by} />
        </div>
        <Textarea
          id={id}
          className="min-h-64 font-mono"
          value={draft}
          placeholder={placeholder}
          aria-invalid={size.over || undefined}
          onChange={(e) => setDraft(e.target.value)}
        />
        <FieldDescription className={cn(size.over && "text-destructive")}>
          {size.lines} of {NOTES_MAX_LINES} lines · {(size.bytes / 1024).toFixed(1)} of{" "}
          {NOTES_MAX_BYTES / 1024} KB
          {size.over && ": too long to save. Shorten them first."}
        </FieldDescription>
      </Field>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't save the notes</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void save()} disabled={!dirty || size.over || saving}>
          {saving && <Spinner />}
          Save
        </Button>
        <Button variant="outline" onClick={takeTheirs} disabled={!dirty || saving}>
          Discard changes
        </Button>
      </div>
    </div>
  );
}

const BY: Record<NonNullable<Notes["by"]>, string> = { user: "by you", lead: "by the lead" };

function LastChanged({ at, by }: { at: string | null; by: Notes["by"] }) {
  if (!at) return <span className="text-xs text-muted-foreground">Never changed</span>;
  const who = by ? ` ${BY[by]}` : "";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="text-xs text-muted-foreground">
          Changed {new Date(at).toLocaleDateString()}
          {who}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {fullTime(at)}
        {who}
      </TooltipContent>
    </Tooltip>
  );
}
