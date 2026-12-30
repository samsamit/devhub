// Settings → Files (docs/specs/file-view.md 1, 3): where a click on a file opens it, and the
// command of the person's external editor, as a draft saved together through projects.setEditor.

import {
  commandLineText,
  errorText,
  parseCommandLine,
  useItem,
  useUnsavedSettings,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from "@dev-hub/core/ui";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { commandProblem, editorName, type Opens } from "../editor.ts";
import {
  editorFailure,
  loadEditor,
  openInEditor,
  proposedEdit,
  saveEditor,
  useEditor,
  useEditorFailure,
  type EditorState,
} from "./editor-data.ts";
import { projectsStore } from "./store.ts";

type Draft = { opens: Opens; line: string };
type Ready = Extract<EditorState, { state: "ready" }>;

const lineOf = (command: readonly string[] | null | undefined) =>
  command ? commandLineText(command[0]!, command.slice(1)) : "";
/** A reason as a sentence of its own. */
const sentence = (why: string | null) => why && errorText(new Error(why));
const draftOf = (s: Ready): Draft => ({
  opens: s.opens,
  line: s.source === "setting" ? lineOf(s.command) : "",
});

export function FilesSettings() {
  const load = useEditor();
  if (load.state === "loading") return <Skeleton className="h-40 w-full" />;
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't read where files open</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={() => void loadEditor()}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return <FilesForm saved={load} />;
}

function FilesForm({ saved }: { saved: Ready }) {
  const was = draftOf(saved);
  // Null until something is changed, so an untouched form follows the setting.
  const [edit, setDraft] = useState<Draft | null>(null);
  const draft = edit ?? was;
  const [error, setError] = useState<string | null>(null);
  // What is wrong is said once the field is left or Save is pressed, not at the first letter.
  const [checked, setChecked] = useState(false);
  const [status, setStatus] = useState<"" | "Saving…" | "Saved">("");
  const field = useRef<HTMLInputElement>(null);
  const failure = useEditorFailure({});
  const failedIn = useItem(projectsStore, failure?.project ?? "", (p) => p?.name);
  // A proposal's Edit fills the form, open already or not; the person saves it.
  const proposed = useSyncExternalStore(proposedEdit.subscribe, proposedEdit.get, proposedEdit.get);
  useEffect(() => {
    if (!proposed) return;
    proposedEdit.set(null);
    change({
      ...(proposed.opens ? { opens: proposed.opens } : {}),
      ...(proposed.command === undefined ? {} : { line: lineOf(proposed.command) }),
    });
  }, [proposed]);
  const line = draft.line.trim();
  const dirty = draft.opens !== was.opens || line !== was.line;
  useUnsavedSettings(dirty);

  const change = (next: Partial<Draft>) => {
    setError(null);
    setStatus("");
    if (next.line !== undefined) setChecked(false);
    setDraft((d) => ({ ...(d ?? was), ...next }));
  };
  const typed = line === "" ? null : parseCommandLine(line);
  // What an empty field falls back to: $VISUAL or $EDITOR's, known only while none is set here.
  const fallback = saved.source === "environment" ? saved.editor : null;
  const found = saved.presets.filter((p) => p.command);
  const missing = saved.presets.filter((p) => !p.command);
  const needed = line === "" && draft.opens === "editor" && !fallback && was.line === "";
  const problem = needed
    ? `Give the editor's command${found.length > 0 ? ", or pick one below" : ""}.`
    : line === ""
      ? null
      : typed === null
        ? "A quote isn't closed."
        : sentence(commandProblem(typed));
  const said = error ?? (checked ? problem : null);
  const named = typed && !problem ? editorName(typed[0]!) : line === "" ? fallback : null;

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || status === "Saving…") return;
    setChecked(true);
    // Focus stays in the form: Save and Discard go away once there is nothing to save.
    field.current?.focus();
    if (problem) return;
    setStatus("Saving…");
    setError(null);
    saveEditor({ opens: draft.opens, ...(line === was.line ? {} : { command: typed }) }).then(
      () => {
        // The program comes back as the absolute path it was found at.
        setDraft(null);
        setStatus("Saved");
        // The failure was the old command's.
        editorFailure.set(null);
      },
      (e: unknown) => {
        setError(errorText(e));
        setStatus("");
      },
    );
  };
  return (
    <form onSubmit={save} noValidate>
      <FieldGroup className="gap-5">
        {failure && (
          <Alert variant="destructive">
            <AlertTitle>
              {failedIn ? `${failedIn} didn't open` : "The editor didn't open"}
            </AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-2">
              <span>{failure.message}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void openInEditor({ project: failure.project })}
              >
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <Field>
          <FieldLabel htmlFor="files-open">Files open</FieldLabel>
          <FieldDescription id="files-open-help">
            What a click on a file in a chat does. Menus always offer both.
          </FieldDescription>
          <Select value={draft.opens} onValueChange={(opens) => change({ opens: opens as Opens })}>
            <SelectTrigger
              id="files-open"
              aria-describedby="files-open-help"
              className="w-full @md:w-72"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="here">In dev-hub</SelectItem>
              <SelectItem value="editor">
                {named ? `In ${named}` : "In an external editor"}
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <div className="flex flex-col gap-3">
          <Field data-invalid={said !== null || undefined}>
            <FieldLabel htmlFor="editor-command">Editor command</FieldLabel>
            <FieldDescription id="editor-command-help">
              <code>{"{path}"}</code> is the file, <code>{"{line}"}</code> the line and{" "}
              <code>{"{project}"}</code> the project's folder. Put quotes around a part with spaces.
              {fallback && ` Left empty, dev-hub uses ${fallback}, from your $VISUAL or $EDITOR.`}
            </FieldDescription>
            <Input
              ref={field}
              id="editor-command"
              className="font-mono"
              value={draft.line}
              title={draft.line || undefined}
              placeholder={fallback ? lineOf(saved.command) : "code -g {path}:{line}"}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              aria-invalid={said !== null || undefined}
              aria-describedby={
                said !== null ? "editor-command-error editor-command-help" : "editor-command-help"
              }
              onChange={(e) => change({ line: e.target.value })}
              onBlur={() => line !== "" && setChecked(true)}
            />
            {said !== null && <FieldError id="editor-command-error">{said}</FieldError>}
          </Field>
          {needed && said === null && <p className="text-sm text-muted-foreground">{problem}</p>}
          {found.length > 0 && (
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Fill in the command"
            >
              <span className="text-xs text-muted-foreground">Fill in:</span>
              {found.map((p) => (
                <Button
                  key={p.id}
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => change({ line: lineOf(p.command) })}
                >
                  {p.name}
                </Button>
              ))}
            </div>
          )}
          {missing.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Not found on this computer: {missing.map((p) => p.name).join(", ")}.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!dirty || status === "Saving…"}>
            Save
          </Button>
          {dirty && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setError(null);
                setChecked(false);
                setDraft(null);
                field.current?.focus();
              }}
            >
              Discard
            </Button>
          )}
          <span role="status" className="text-sm text-muted-foreground">
            {status}
          </span>
        </div>
      </FieldGroup>
    </form>
  );
}
