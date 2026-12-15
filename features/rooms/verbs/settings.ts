import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Settings } from "../contract.ts";
import { emit } from "../rooms.ts";
import { createRoomsStore } from "../store.ts";

export const settings = defineVerb({
  name: "rooms.settings",
  scope: "free",
  risk: "read",
  description:
    "The rooms settings: pauseAfter, how many messages a room delivers without a message " +
    "from the user before it pauses (0: never). Reads only.",
  input: z.object({}),
  output: Settings,
  run: async (_input, ctx) => ({ pauseAfter: createRoomsStore(ctx.db).pauseAfter() }),
});

export const setPauseAfter = defineVerb({
  name: "rooms.setPauseAfter",
  scope: "free",
  risk: "write",
  // The loop guard is the user's brake on rooms: agents can't loosen it.
  agents: false,
  description:
    "Sets pauseAfter: a room pauses after this many messages delivered without a message " +
    "from the user (0: never pause). Applies to the next delivery. Only the user may call it.",
  input: Settings,
  output: Settings,
  run: async ({ pauseAfter }, ctx) => {
    createRoomsStore(ctx.db).setPauseAfter(pauseAfter);
    const out = { pauseAfter };
    emit(ctx, { type: "rooms.settings", settings: out });
    return out;
  },
});
