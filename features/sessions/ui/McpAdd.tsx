// Add server (docs/specs/mcp-servers.md 8): a dialog that builds the server's JSON from fields
// and sends it as one secret string. Values (env, headers) are password inputs, never shown
// again, and everything is cleared when the dialog closes.

import { errorText } from "@dev-hub/core/client";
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
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  NativeSelect,
  NativeSelectOption,
  Spinner,
  Textarea,
} from "@dev-hub/core/ui";
import { PlusIcon, XIcon } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { SERVER_NAME } from "../mcp/names.ts";
import { addMcp } from "./mcp-data.ts";
import { buildConfig, pairProblem, WHERE, type McpDraft } from "./mcp-view.ts";

type Scope = "user" | "project" | "local";

const BLANK: McpDraft = { transport: "stdio", command: "", args: "", url: "", pairs: [] };

const SCOPE_HELP: Record<Scope, string> = {
  local: "Only you, in this project.",
  project: "Shared with everyone through the repo's .mcp.json.",
  user: "You, in every project.",
};

export function AddServer({
  providerId,
  projectId,
}: {
  providerId: string;
  projectId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<Scope>(projectId ? "local" : "user");
  const [draft, setDraft] = useState<McpDraft>(BLANK);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [badPairs, setBadPairs] = useState<number[]>([]);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  /** The newest attempt: an answer for an older one, or one after the dialog closed, is ignored. */
  const attempt = useRef(0);
  const reset = () => {
    attempt.current += 1;
    setName("");
    setScope(projectId ? "local" : "user");
    setDraft(BLANK);
    setErrors({});
    setBadPairs([]);
    setProblem(undefined);
    setBusy(false);
  };
  const close = () => {
    setOpen(false);
    reset();
  };
  const change = (patch: Partial<McpDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const remote = draft.transport !== "stdio";
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (!SERVER_NAME.test(name)) {
      found.name = "Use letters, digits, _ and -, up to 64, not starting with -.";
    }
    if (!remote && draft.command.trim() === "") found.command = "Give the command to run.";
    if (remote) {
      try {
        if (!["http:", "https:"].includes(new URL(draft.url.trim()).protocol)) throw new Error();
      } catch {
        found.url = "Give an http or https address.";
      }
    }
    const pairs = pairProblem(draft.pairs);
    if (pairs) found.pairs = pairs.message;
    setErrors(found);
    setBadPairs(pairs?.rows ?? []);
    if (Object.keys(found).length > 0 || pairs) {
      const first = found.name
        ? "mcp-name"
        : found.command
          ? "mcp-command"
          : found.url
            ? "mcp-url"
            : `mcp-pair-${pairs!.rows[0]}`;
      document.getElementById(first)?.focus();
      return;
    }
    setBusy(true);
    setProblem(undefined);
    const mine = ++attempt.current;
    try {
      await addMcp(providerId, projectId, scope, name, buildConfig(draft));
      if (attempt.current !== mine) return;
      close();
    } catch (error) {
      if (attempt.current !== mine) return;
      setProblem(errorText(error));
      setBusy(false);
    }
  };
  const pairLabel = remote ? "Headers" : "Environment";
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // The call is on its way: the dialog stays until it answers.
        if (!next && busy) return;
        if (next) setOpen(true);
        else close();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <PlusIcon />
          Add server
        </Button>
      </DialogTrigger>
      {/* The title and the buttons stay in view; the fields between them scroll (T-110). */}
      <DialogContent className="flex flex-col overflow-hidden">
        <form onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Add an MCP server</DialogTitle>
            <DialogDescription>
              It reaches new sessions, not the ones running now.
            </DialogDescription>
          </DialogHeader>
          {/* The padding keeps focus rings inside the scroller's clip. */}
          <div className="-mx-4 flex min-h-0 flex-col gap-4 overflow-y-auto px-4 py-1">
            <FieldGroup className="gap-4">
              <Field data-invalid={errors.name ? true : undefined}>
                <FieldLabel htmlFor="mcp-name">Name</FieldLabel>
                <Input
                  id="mcp-name"
                  value={name}
                  autoComplete="off"
                  aria-invalid={errors.name ? true : undefined}
                  onChange={(e) => setName(e.target.value)}
                />
                {errors.name ? <FieldError>{errors.name}</FieldError> : null}
              </Field>
              <Field>
                <FieldLabel htmlFor="mcp-scope">Keep it for</FieldLabel>
                <NativeSelect
                  id="mcp-scope"
                  value={scope}
                  onChange={(e) => setScope(e.target.value as Scope)}
                >
                  {projectId ? <NativeSelectOption value="local">Local</NativeSelectOption> : null}
                  {projectId ? (
                    <NativeSelectOption value="project">Project</NativeSelectOption>
                  ) : null}
                  <NativeSelectOption value="user">User</NativeSelectOption>
                </NativeSelect>
                <FieldDescription>{SCOPE_HELP[scope]}</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="mcp-transport">Transport</FieldLabel>
                <NativeSelect
                  id="mcp-transport"
                  value={draft.transport}
                  onChange={(e) =>
                    change({ transport: e.target.value as McpDraft["transport"], pairs: [] })
                  }
                >
                  <NativeSelectOption value="stdio">stdio (a command)</NativeSelectOption>
                  <NativeSelectOption value="http">HTTP (a URL)</NativeSelectOption>
                  <NativeSelectOption value="sse">SSE (a URL)</NativeSelectOption>
                </NativeSelect>
              </Field>
              {remote ? (
                <Field data-invalid={errors.url ? true : undefined}>
                  <FieldLabel htmlFor="mcp-url">URL</FieldLabel>
                  <Input
                    id="mcp-url"
                    type="url"
                    placeholder="https://…"
                    value={draft.url}
                    autoComplete="off"
                    aria-invalid={errors.url ? true : undefined}
                    onChange={(e) => change({ url: e.target.value })}
                  />
                  {errors.url ? <FieldError>{errors.url}</FieldError> : null}
                </Field>
              ) : (
                <>
                  <Field data-invalid={errors.command ? true : undefined}>
                    <FieldLabel htmlFor="mcp-command">Command</FieldLabel>
                    <Input
                      id="mcp-command"
                      value={draft.command}
                      autoComplete="off"
                      aria-invalid={errors.command ? true : undefined}
                      onChange={(e) => change({ command: e.target.value })}
                    />
                    {errors.command ? <FieldError>{errors.command}</FieldError> : null}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="mcp-args">Arguments</FieldLabel>
                    <Textarea
                      id="mcp-args"
                      rows={3}
                      value={draft.args}
                      onChange={(e) => change({ args: e.target.value })}
                    />
                    <FieldDescription>One per line.</FieldDescription>
                  </Field>
                </>
              )}
              <FieldSet data-invalid={errors.pairs ? true : undefined}>
                <FieldLegend variant="label">{pairLabel}</FieldLegend>
                {draft.pairs.map((pair, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input
                      id={`mcp-pair-${i}`}
                      aria-label={`${pairLabel} name ${i + 1}`}
                      aria-invalid={badPairs.includes(i) ? true : undefined}
                      placeholder="Name"
                      autoComplete="off"
                      value={pair.key}
                      onChange={(e) =>
                        change({
                          pairs: draft.pairs.map((p, j) =>
                            j === i ? { ...p, key: e.target.value } : p,
                          ),
                        })
                      }
                    />
                    <Input
                      type="password"
                      aria-label={`${pairLabel} value ${i + 1}`}
                      placeholder="Value"
                      autoComplete="off"
                      value={pair.value}
                      onChange={(e) =>
                        change({
                          pairs: draft.pairs.map((p, j) =>
                            j === i ? { ...p, value: e.target.value } : p,
                          ),
                        })
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${pairLabel.toLowerCase()} row ${i + 1}`}
                      onClick={() => change({ pairs: draft.pairs.filter((_, j) => j !== i) })}
                    >
                      <XIcon />
                    </Button>
                  </div>
                ))}
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => change({ pairs: [...draft.pairs, { key: "", value: "" }] })}
                  >
                    <PlusIcon />
                    Add {remote ? "header" : "variable"}
                  </Button>
                </div>
                {errors.pairs ? <FieldError>{errors.pairs}</FieldError> : null}
                <FieldDescription>
                  dev-hub never shows these again; Claude Code keeps them in its config file.
                </FieldDescription>
              </FieldSet>
            </FieldGroup>
            {problem ? (
              <Alert variant="destructive">
                <AlertDescription>{problem}</AlertDescription>
              </Alert>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Spinner /> : null}
              Add server
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Remove, confirmed: Claude Code deletes the server from its scope's config. */
export function RemoveDialog({
  name,
  scope,
  open,
  onOpenChange,
  onConfirm,
}: {
  name: string;
  scope: Scope;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs the removal (the row's own, which shows the wait and a failure). */
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Claude Code deletes it from {WHERE[scope]}; running sessions keep it until they restart.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
