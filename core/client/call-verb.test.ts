import { expect, it } from "vite-plus/test";
import { callVerb, errorText, VerbError } from "./call-verb.ts";

const answer = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status });

it("returns the verb's output", async () => {
  const fetchImpl = answer(200, { ok: true, output: { text: "hi" } }) as typeof fetch;
  expect(await callVerb("demo.greet", { name: "Ada" }, fetchImpl)).toEqual({ text: "hi" });
});

it("throws a VerbError with the server's message and status", async () => {
  const fetchImpl = answer(400, { ok: false, error: "name is required" }) as typeof fetch;
  const error = await callVerb("demo.greet", {}, fetchImpl).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(VerbError);
  expect(error).toMatchObject({ message: "name is required", status: 400, verb: "demo.greet" });
});

it("writes an error as a sentence: capital first, a full stop unless it ends in one", () => {
  expect(errorText(new Error(" name is required "))).toBe("Name is required.");
  expect(errorText("Done!")).toBe("Done!");
});
