// The wake's settings (durable-lead spec, 3.5): one switch, the loop guard's
// count and its pauseAfter, and Resume. Changing them is the user's alone.

import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { createWakeStore, PAUSE_AFTER_DEFAULT, type Wake } from "../wake.ts";

const State = z.object({
  on: z.boolean().describe("Whether the lead is woken at all (on by default)."),
  count: z.number().describe("Wake turns in a row without a message from the user."),
  pauseAfter: z
    .number()
    .describe(`Wakes pause when count reaches this (default ${PAUSE_AFTER_DEFAULT}); 0: never.`),
  paused: z
    .boolean()
    .describe("True while paused: reports collect until the user writes or resumes."),
  held: z.number().describe("Reports not yet told to the lead."),
});

export const wakeVerbs = (wake: Wake) => [
  defineVerb({
    name: "lead.wakeGuard",
    risk: "read",
    scope: "free",
    description:
      "The lead's wake and its loop guard: whether wakes are on, how many wake turns ran in a " +
      "row without the user, the count they pause at (pauseAfter; 0 never pauses), whether " +
      "they are paused, and how many reports wait. A wake is one turn dev-hub sends the lead " +
      "when sessions it started finish, ask the user or fail.",
    input: z.object({}),
    output: State,
    run: async (_input, ctx) => createWakeStore(ctx.db).state(),
  }),
  defineVerb({
    name: "lead.setWake",
    risk: "write",
    scope: "free",
    agents: false,
    description:
      "Turns the lead's wakes on or off. Off, nothing is collected (reports waiting are " +
      "dropped) and the lead learns how its sessions stand only from lead.status when the " +
      "user next writes. Only the user may call it, not an agent.",
    input: z.object({ on: z.boolean().describe("True: wake the lead; false: don't.") }),
    output: State,
    run: async ({ on }, ctx) => {
      const store = createWakeStore(ctx.db);
      store.setOn(on);
      if (!on) store.dropUntold();
      wake.changed(ctx);
      return store.state();
    },
  }),
  defineVerb({
    name: "lead.setWakeGuard",
    risk: "write",
    scope: "free",
    agents: false,
    description:
      "Sets how many wake turns in a row without the user pause the lead's wakes " +
      `(default ${PAUSE_AFTER_DEFAULT}; 0: never pause). Only the user may call it, not an agent.`,
    input: z.object({
      pauseAfter: z.number().int().min(0).max(1000).describe("The count; 0 never pauses."),
    }),
    output: State,
    run: async ({ pauseAfter }, ctx) => {
      const store = createWakeStore(ctx.db);
      store.setPauseAfter(pauseAfter);
      wake.changed(ctx);
      // A higher count may end a pause: what waits goes after the settle window.
      wake.schedule(ctx);
      return store.state();
    },
  }),
  defineVerb({
    name: "lead.resumeWakes",
    risk: "write",
    scope: "free",
    agents: false,
    description:
      "Ends a pause of the lead's wakes and sends what waited: the count starts over and the " +
      "reports that waited go to the lead now, unless it is working or waiting for the user. " +
      "Also sends the reports held after the lead's chat failed (that resumes the chat). Only " +
      "the user may call it, not an agent.",
    input: z.object({}),
    output: State,
    run: async (_input, ctx) => {
      const store = createWakeStore(ctx.db);
      store.setCount(0);
      wake.changed(ctx);
      await wake.flush(ctx);
      return store.state();
    },
  }),
];
