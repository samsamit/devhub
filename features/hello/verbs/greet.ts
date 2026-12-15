import { defineVerb } from "@dev-hub/core";
import { z } from "zod";

export const greet = defineVerb({
  name: "hello.greet",
  scope: "free",
  risk: "read",
  description:
    "Returns a greeting for a name. An example verb that shows the shape every verb follows.",
  input: z.object({ name: z.string().min(1).describe("Who to greet.") }),
  output: z.object({ text: z.string().describe("The greeting.") }),
  run: async ({ name }) => ({ text: `Hello, ${name}!` }),
});
