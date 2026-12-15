// A script action's command (spec 6): the path and arguments the person pins, and whether the pin
// still holds. It calls triggers.setCommand from the person's own click only.

import { errorText } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Spinner,
  Textarea,
} from "@dev-hub/core/ui";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { CommandState, Trigger } from "../contract.ts";
import { getTrigger, setCommand, useVerbLoad } from "./data.ts";

export function CommandEditor({ trigger, actionId }: { trigger: Trigger; actionId: string }) {
  const { load, set } = useVerbLoad(
    async () => (await getTrigger(trigger)).commands.find((c) => c.actionId === actionId) ?? null,
    [trigger.id, trigger.projectId, trigger.definitionHash, actionId],
  );
  const state: CommandState | null = load.state === "ready" ? load.value : null;
  const [command, setCommandText] = useState("");
  const [args, setArgs] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // What is pinned fills the fields, until the person types.
  useEffect(() => {
    if (state?.command) {
      setCommandText(state.command);
      setArgs(state.args.join("\n"));
    }
  }, [state?.command, state?.args.join("\n")]);
  const pin = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const out = await setCommand(
        trigger,
        actionId,
        command.trim(),
        args.split("\n").filter((a) => a !== ""),
      );
      set(out.commands.find((c) => c.actionId === actionId) ?? null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const changed = state?.state === "changed";
  const same = !!state?.command && state.command === command.trim();
  return (
    <div className="flex flex-col gap-2 rounded-md bg-muted/40 p-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">Pin</span>
        {load.state === "loading" && <Spinner />}
        {state?.state === "pinned" && <Badge variant="outline">Pinned</Badge>}
        {changed && <Badge variant="outline">Changed: confirm it</Badge>}
        {load.state === "ready" && !state?.command && (
          <Badge variant="outline">No command set</Badge>
        )}
      </div>
      <Field>
        <FieldLabel htmlFor={`command-${actionId}`}>Command</FieldLabel>
        <Input
          id={`command-${actionId}`}
          value={command}
          placeholder="/Users/you/bin/notify.sh"
          onChange={(e) => setCommandText(e.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`args-${actionId}`}>Arguments, one per line</FieldLabel>
        <Textarea
          id={`args-${actionId}`}
          className="min-h-12 font-mono text-xs"
          value={args}
          onChange={(e) => setArgs(e.target.value)}
        />
        <FieldDescription>
          An absolute path, outside every project folder, and so is every file or folder named in
          the arguments (also after an =). No shell. It runs in a folder of dev-hub's own, not in
          the project; the item and the project's path arrive as JSON on standard input, never in
          the arguments.
        </FieldDescription>
      </Field>
      <Alert>
        <TriangleAlertIcon className="text-status-warning" />
        <AlertDescription className="flex flex-col gap-1">
          <span>
            Imports aren't pinned. Only the program and the files named in the arguments are; what a
            script imports or loads can change after you approve it.
          </span>
          <span>
            A named file must not change by itself: pass an output folder, not a file the script
            writes.
          </span>
          <span>Don't put secrets in arguments: agents can read them.</span>
        </AlertDescription>
      </Alert>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {changed && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertDescription>
            {state.reason}. The trigger does nothing until you confirm the command and switch it on
            again.
          </AlertDescription>
        </Alert>
      )}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !command.trim()}
          onClick={() => void pin()}
        >
          {busy && <Spinner />}
          {changed && same ? "Confirm this command" : "Pin this command"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        A new or changed command pauses the trigger: switch it on again to approve it.
      </p>
    </div>
  );
}
