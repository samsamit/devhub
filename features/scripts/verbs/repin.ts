import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { emitChanged } from "../events.ts";
import { useOf } from "../uses.ts";

const id = z.string().min(1).describe("The use's id, from scripts.list.");

export const repin = defineVerb({
  name: "scripts.repin",
  scope: "beyond",
  risk: "write",
  // Confirming a changed file is the user's approval of what will run: theirs alone.
  agents: false,
  description:
    "The user's alone: confirms a command's files as they are now, through the setting that " +
    "runs it (workspaces.setSetting confirm, triggers.setCommand with the same command, " +
    "projects.setEditor, connectors.edit). A trigger that was on pauses until the user " +
    "switches it on again. Emits scripts.changed and the setting's own event.",
  input: z.object({ id }),
  output: z.object({}),
  run: async (input, ctx) => {
    await (await useOf(ctx, input.id)).repin();
    emitChanged(ctx);
    return {};
  },
});
