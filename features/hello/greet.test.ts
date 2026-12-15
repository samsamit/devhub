import { createEventBus, openDatabase } from "@dev-hub/core";
import { expect, it } from "vite-plus/test";
import { greet } from "./verbs/greet.ts";

const ctx = { db: openDatabase(":memory:"), emit: createEventBus().emit };

it("greets by name", async () => {
  expect(await greet.run({ name: "Ada" }, ctx)).toEqual({ text: "Hello, Ada!" });
});
