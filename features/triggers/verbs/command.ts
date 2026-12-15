import { CommandError, defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { pinOf, pinProblem, WARNINGS, workDir } from "../command.ts";
import { CommandState, Trigger } from "../contract.ts";
import type { Engine } from "../engine.ts";
import { projectsOf } from "../env.ts";
import { definitionHash } from "../hash.ts";
import { createStore, type Stored } from "../store.ts";
import { mustNameProject, projectId, triggerId, triggerIn, upserted } from "../triggers.ts";

/** Each script action's command and whether its pin still holds, as a run would find it now. */
export async function commandStates(
  t: Pick<Stored, "actions"> & { id?: string; commands?: Stored["commands"] },
  projects: readonly { path: string }[],
): Promise<CommandState[]> {
  const folders = projects.map((p) => p.path);
  return Promise.all(
    t.actions
      .filter((a) => a.type === "script")
      .map(async ({ id }): Promise<CommandState> => {
        const pin = t.commands?.[id];
        if (!pin) return { actionId: id, command: null, args: [], state: "notSet" };
        const reason = await pinProblem(pin, folders, workDir(t.id ?? ""));
        return {
          actionId: id,
          command: pin.command,
          args: pin.args,
          fingerprint: pin.fingerprint,
          state: reason ? "changed" : "pinned",
          ...(reason ? { reason } : {}),
        };
      }),
  );
}

export const setCommand = (engine: Engine) =>
  defineVerb({
    name: "triggers.setCommand",
    scope: { project: "projectId" },
    risk: "write",
    // It names a program dev-hub runs as the person: theirs alone (spec 6, ADR 0014).
    agents: false,
    description:
      "The user's alone: sets (or confirms again) the command of a trigger's script action and " +
      "pins it. The command is an absolute path (a script of the user's lives in " +
      "$DEV_HUB_HOME/scripts by default, scripts.list), and so is every argument that names a file; " +
      "each, symlinks resolved, must lie outside every project folder (hidden ones too). The " +
      "pin is part of what the user approves, so a trigger that is on pauses until they " +
      "switch it on again; the same command again after a 'changed' run re-pins what is now " +
      "there. No shell, no placeholders: the item comes as JSON on the script's standard input. " +
      "Imports and what a script loads are not pinned, and a named file must not change by itself (pass an output folder, not a file); the answer says so. Emits triggers.upserted.",
    input: z.object({
      projectId,
      triggerId,
      actionId: z.string().min(1).describe("The script action's id (from triggers.get)."),
      command: z.string().min(1).max(4_000).describe("The executable: an absolute path."),
      args: z
        .array(z.string().max(4_000))
        .max(50)
        .default([])
        .describe("Its arguments, each its own item; a file by absolute path."),
    }),
    output: z.object({
      trigger: Trigger.describe("The trigger as it is now."),
      commands: z.array(CommandState).describe("Each script action's command and pin state."),
      warnings: z.array(z.string()).describe("What the pin does not cover."),
    }),
    run: async (input, ctx) => {
      mustNameProject(ctx, input.projectId);
      const store = createStore(ctx.db);
      const old = triggerIn(store, input.projectId, input.triggerId);
      if (!old.actions.some((a) => a.id === input.actionId && a.type === "script")) {
        throw new VerbFailure(
          `the trigger has no script action ${input.actionId}; see triggers.get`,
        );
      }
      const projects = await projectsOf(ctx);
      let pin;
      try {
        pin = await pinOf(
          input.command,
          input.args,
          projects.map((p) => p.path),
          workDir(old.id),
        );
      } catch (error) {
        if (error instanceof CommandError) throw new VerbFailure(error.message);
        throw error;
      }
      const at = new Date(engine.now()).toISOString();
      const saved = store.tx(() => {
        store.setCommand(old.id, input.actionId, pin);
        const next = store.get(old.id)!;
        // A new pin is a new definition: what is on needs the person's approval again.
        return definitionHash(next) !== definitionHash(old) && next.state === "on"
          ? store.update(
              old.id,
              { state: "paused", pausedReason: "its command changed: switch it on to approve it" },
              at,
            )!
          : next;
      });
      if (saved.state === "paused" && old.state === "on")
        await engine.cancel(saved.id, "the trigger is paused: its command changed");
      return {
        trigger: upserted(ctx, store, saved),
        commands: await commandStates(saved, projects),
        warnings: WARNINGS,
      };
    },
  });
