// The harness's "user" place follows the default Claude provider: one
// with a config folder of its own makes that folder the user's Claude folder
// (docs/specs/providers.md); otherwise, and with sessions off, it is as before.

import type { VerbContext } from "@dev-hub/core";
import { expect, it } from "vite-plus/test";
import { livePlaces } from "./places.ts";

const base = { claudeHome: "/home/u/.claude", managedDir: "/etc/claude-code" };

const work = (on: boolean) => ({ directory: "/home/u/.claude-work", default: on });
const own = (on: boolean) => ({ directory: null, default: on });

const ctxWith = (answers: Record<string, unknown>): VerbContext =>
  ({
    db: undefined,
    emit: () => {},
    verb: (name: string) => name in answers,
    call: async (name: string) => {
      const answer = answers[name];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  }) as unknown as VerbContext;

it("reads the default provider's config folder as the user's Claude folder", async () => {
  const ctx = ctxWith({ "sessions.providers": { providers: [work(true)] } });
  expect((await livePlaces(ctx, base)).claudeHome).toBe("/home/u/.claude-work");
});

it("keeps Claude's own folder for a provider on it, with sessions off, or on an error", async () => {
  expect(
    (
      await livePlaces(
        ctxWith({ "sessions.providers": { providers: [work(false), own(true)] } }),
        base,
      )
    ).claudeHome,
  ).toBe(base.claudeHome);
  expect((await livePlaces(ctxWith({}), base)).claudeHome).toBe(base.claudeHome);
  const failing = ctxWith({ "sessions.providers": new Error("down") });
  expect((await livePlaces(failing, base)).claudeHome).toBe(base.claudeHome);
});

it("still adds the library's plugin folders", async () => {
  const plugins = [{ path: "/lib", place: "library" }];
  const ctx = ctxWith({
    "library.plugins": { plugins },
    "sessions.providers": { providers: [own(false), work(true)] },
  });
  expect(await livePlaces(ctx, base)).toEqual({
    ...base,
    claudeHome: "/home/u/.claude-work",
    plugins,
  });
});
