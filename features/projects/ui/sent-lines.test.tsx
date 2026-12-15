// @vitest-environment happy-dom
// Lines of a file in a sent message (docs/specs/context-picker.md 2, 6): the
// transcript shows the same chip, and a click opens the file at that range,
// remembering the chat it was in.

import {
  closeView,
  contextBlock,
  forgetChatTargets,
  layoutStore,
  MentionScopeProvider,
  setContextKinds,
  setMentions,
  splitContext,
  openedFrom,
} from "@dev-hub/core/client";
import { SentContext } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { filesContext } from "./lines.ts";
import { projectsMentions } from "./mentions.tsx";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  listenToHub: () => () => {},
}));

beforeEach(() => {
  setMentions(projectsMentions);
  setContextKinds([filesContext]);
  callVerb.mockImplementation(async (name: string) =>
    name === "projects.list"
      ? { projects: [{ id: "p1", name: "api", path: "/work/api", hidden: false }] }
      : { path: "/work/api/src/a.ts", exists: true, kind: "file", size: 10 },
  );
});
afterEach(() => {
  cleanup();
  setMentions([]);
  setContextKinds([]);
  forgetChatTargets();
  closeView("right");
  callVerb.mockReset();
});

it("shows lines as the same chip, and a click opens the file at those lines from this chat", async () => {
  const sent = splitContext(
    `look\n\n${contextBlock([
      {
        kind: "file",
        target: "src/a.ts:L12-L18",
        params: { project: "p1", h: "abc12345" },
        mode: "full",
        title: "src/a.ts:12–18",
        text: "    12→x",
      },
    ])}`,
  );
  expect(sent.items).toHaveLength(1);
  render(
    <MentionScopeProvider project="p1" chat={{ kind: "session", id: "s1" }} chatName="Build T-64">
      <SentContext items={sent.items} block={sent.block} />
    </MentionScopeProvider>,
  );
  const chip = await screen.findByRole("button", { name: "Preview src/a.ts:L12-L18" });
  // The kind's own default mode needs no tag.
  expect(screen.queryByText("Full")).toBeNull();
  fireEvent.click(chip);
  const view = {
    kind: "projects.file",
    params: { project: "p1", path: "src/a.ts", from: "12", to: "18" },
  };
  expect(layoutStore.getState().views.right).toEqual(view);
  expect(openedFrom(view)).toMatchObject({
    chat: { kind: "session", id: "s1" },
    label: "Build T-64",
    project: "p1",
  });
});
