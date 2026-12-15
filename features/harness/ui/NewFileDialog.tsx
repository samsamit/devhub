// Creating a skill, agent or rule (harness.create): where it goes, its name,
// and for a skill or agent the description Claude reads to pick it, then its
// text. The verb checks it; a refusal shows in the dialog.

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
import { composeFile, SCOPE_HINT, SCOPE_LABEL } from "./format.ts";
import { useAction } from "./load.ts";
import type { HarnessFile, HarnessKind, PluginDir, Scope } from "./types.ts";

const KIND_NAME: Record<HarnessKind, string> = { skill: "skill", agent: "agent", rule: "rule" };

const NAME_HINT: Record<HarnessKind, string> = {
  skill: "Lowercase letters, digits and hyphens. Saved as .claude/skills/<name>/SKILL.md.",
  agent: "Lowercase letters, digits and hyphens. Saved as .claude/agents/<name>.md.",
  rule: "CLAUDE.md, or a file under .claude/rules such as testing or ui/tokens.",
};

const LIBRARY_FILE: Record<Exclude<HarnessKind, "rule">, string> = {
  skill: "skills/<name>/SKILL.md",
  agent: "agents/<name>.md",
};

const DESCRIPTION_HINT: Record<Exclude<HarnessKind, "rule">, string> = {
  skill: "What Claude reads to decide when to load the skill.",
  agent: "What Claude reads to decide when to hand work to this agent.",
};

const BODY_LABEL: Record<HarnessKind, string> = {
  skill: "Instructions",
  agent: "System prompt",
  rule: "Text",
};

export function NewFileDialog({
  projectId,
  library,
  personal,
  kind,
  onClose,
  onCreated,
}: {
  projectId: string;
  /** dev-hub's library, offered as a place for skills and agents; null when it is off. */
  library: PluginDir | null;
  /** The project's personal library, offered likewise; null when it isn't loaded. */
  personal: PluginDir | null;
  /** The kind to create; null keeps the dialog closed. */
  kind: HarnessKind | null;
  onClose: () => void;
  onCreated: (file: HarnessFile) => void;
}) {
  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {kind && (
          <NewFileForm
            key={kind}
            projectId={projectId}
            library={library}
            personal={personal}
            kind={kind}
            onClose={onClose}
            onCreated={onCreated}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function NewFileForm({
  projectId,
  library,
  personal,
  kind,
  onClose,
  onCreated,
}: {
  projectId: string;
  library: PluginDir | null;
  personal: PluginDir | null;
  kind: HarnessKind;
  onClose: () => void;
  onCreated: (file: HarnessFile) => void;
}) {
  const scopes: Scope[] =
    kind === "rule"
      ? ["project", "user", "local"]
      : [
          "project",
          ...(personal ? (["personal"] as const) : []),
          "user",
          ...(library ? (["library"] as const) : []),
        ];
  const [scope, setScope] = useState<Scope>("project");
  const plugin = scope === "library" ? library : scope === "personal" ? personal : null;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const { busy, error, run } = useAction();
  const local = scope === "local";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const result = await run<{ file: HarnessFile }>("harness.create", {
      projectId,
      kind,
      scope,
      name: local ? "CLAUDE.local.md" : name.trim(),
      content: composeFile(kind, { name, description, body }),
    });
    if (result) onCreated(result.file);
  };

  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
      <DialogHeader>
        <DialogTitle>New {KIND_NAME[kind]}</DialogTitle>
        <DialogDescription>
          Written straight into Claude Code's files; dev-hub keeps no copy.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="harness-new-scope">Where</FieldLabel>
          <NativeSelect
            id="harness-new-scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as Scope)}
          >
            {scopes.map((s) => (
              <NativeSelectOption key={s} value={s}>
                {SCOPE_LABEL[s]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldDescription>{SCOPE_HINT[scope]}.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="harness-new-name">Name</FieldLabel>
          <Input
            id="harness-new-name"
            value={local ? "CLAUDE.local.md" : name}
            disabled={local}
            onChange={(e) => setName(e.target.value)}
            required
            autoFocus
            placeholder={kind === "rule" ? "testing" : undefined}
            className="font-mono"
          />
          <FieldDescription>
            {local
              ? "The local scope holds one rule, CLAUDE.local.md."
              : plugin && kind !== "rule"
                ? `Lowercase letters, digits and hyphens. Saved in the ${
                    scope === "personal" ? "project library" : "library"
                  } as ${LIBRARY_FILE[kind]}. Sessions see it as ${plugin.name}:<name>.`
                : NAME_HINT[kind]}
          </FieldDescription>
        </Field>
        {kind !== "rule" && (
          <Field>
            <FieldLabel htmlFor="harness-new-description">Description</FieldLabel>
            <Input
              id="harness-new-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              required
            />
            <FieldDescription>{DESCRIPTION_HINT[kind]}</FieldDescription>
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="harness-new-body">{BODY_LABEL[kind]}</FieldLabel>
          <Textarea
            id="harness-new-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={8}
            className="max-h-80 font-mono text-xs"
          />
          {kind !== "rule" && (
            <FieldDescription>
              Markdown. Add more frontmatter fields (tools, model) by editing the file after.
            </FieldDescription>
          )}
        </Field>
        {error && <FieldError>{error}</FieldError>}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? "Creating…" : "Create"}
        </Button>
      </DialogFooter>
    </form>
  );
}
