// Setting one value in one Claude Code settings file (harness.setSetting):
// which file, the dotted key and the value. Lists are set whole, so the box
// starts with the chosen file's own items. Claude's schema checks the value;
// a refusal shows in the dialog.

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
  Input,
  NativeSelect,
  NativeSelectOption,
  Textarea,
} from "@dev-hub/core/ui";
import { useState, type FormEvent } from "react";
import { parseValue, SCOPE_LABEL, shortPath, valueText } from "./format.ts";
import { useAction } from "./load.ts";
import type { Scope, Setting, SettingsFile } from "./types.ts";

export type SettingTarget = { setting: Setting | null; scope: Scope };

const SECRET = /^env\./;

/** What `scope`'s file itself sets for `setting`: its value, or for a list its own items. */
export function fileValue(setting: Setting | null, scope: Scope): unknown {
  if (!setting || SECRET.test(setting.key)) return undefined;
  if (setting.kind === "list") {
    const items = setting.entries.filter((e) => e.scope === scope).map((e) => e.value);
    return items.length > 0 ? items : undefined;
  }
  if (setting.from?.scope === scope) return setting.value;
  return setting.overrides.find((o) => o.scope === scope)?.value;
}

type Project = { id: string; name: string; path: string };

export function SettingDialog({
  projectId,
  project,
  files,
  target,
  onClose,
}: {
  projectId: string;
  /** The project, for writing its files' paths short; undefined until loaded. */
  project?: Project;
  /** The settings files, for the file choice. */
  files: SettingsFile[];
  /** What to edit; null keeps the dialog closed. */
  target: SettingTarget | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {target && (
          <SettingForm
            projectId={projectId}
            project={project}
            files={files}
            target={target}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function SettingForm({
  projectId,
  project,
  files,
  target,
  onClose,
}: {
  projectId: string;
  project?: Project;
  files: SettingsFile[];
  target: SettingTarget;
  onClose: () => void;
}) {
  const { setting } = target;
  const writable = files.filter((f) => f.scope !== "managed");
  const [scope, setScope] = useState<Scope>(target.scope);
  const [key, setKey] = useState(setting?.key ?? "");
  const [text, setText] = useState(valueText(fileValue(setting, target.scope)));
  const { busy, error, run } = useAction();
  const secret = SECRET.test(key);

  const pickScope = (next: Scope) => {
    setScope(next);
    if (setting) setText(valueText(fileValue(setting, next)));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await run("harness.setSetting", {
      projectId,
      scope,
      key: key.trim(),
      value: secret ? text : parseValue(text),
      // Refused if the file moved on since this view loaded (Claude Code adds permission rules).
      ...(setting && !secret ? { expected: { value: fileValue(setting, scope) } } : {}),
    });
    if (saved) onClose();
  };

  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{setting ? `Set ${setting.key}` : "Set a value"}</DialogTitle>
        <DialogDescription>
          Written into the chosen settings file; its other values and their order stay.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="harness-setting-file">File</FieldLabel>
          <NativeSelect
            id="harness-setting-file"
            value={scope}
            onChange={(e) => pickScope(e.target.value as Scope)}
          >
            {writable.map((f) => (
              <NativeSelectOption key={f.scope} value={f.scope} title={f.path}>
                {SCOPE_LABEL[f.scope]}: {shortPath(f.path, project)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor="harness-setting-key">Key</FieldLabel>
          <Input
            id="harness-setting-key"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            disabled={setting !== null}
            required
            autoFocus={setting === null}
            placeholder="permissions.defaultMode"
            className="font-mono"
          />
          <FieldDescription>
            {setting
              ? (setting.description ?? "Claude Code's schema doesn't describe this key.")
              : "Dotted, as the list names it: model, env.FOO."}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="harness-setting-value">Value</FieldLabel>
          <Textarea
            id="harness-setting-value"
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            autoFocus={setting !== null}
            rows={setting?.kind === "list" ? 8 : 3}
            className="max-h-80 font-mono text-xs"
          />
          <FieldDescription>
            {secret
              ? "Saved as text, replacing the current value, which isn't shown as env values can hold secrets."
              : setting?.kind === "list"
                ? "A JSON list of this file's items; the other files' items stay in force."
                : 'JSON (true, 3, ["Read"]) or plain text, which is saved as text.'}
          </FieldDescription>
        </Field>
        {error && <FieldError>{error}</FieldError>}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || (secret && text === "")}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}
