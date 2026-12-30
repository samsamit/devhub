// @vitest-environment happy-dom
// The page mention (docs/specs/mentions.md 3): a link's chip shows the page's
// live title, its card the revision and ticket, a click opens it beside the
// chat; a page that is gone shows as such.

import { layoutStore, setMentions, type HubEvent } from "@dev-hub/core/client";
import { Markdown } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Page } from "../contract.ts";
import { pagesMentions } from "./mentions.tsx";

const hub = vi.hoisted(() => ({ listeners: new Set<(e: HubEvent) => void>() }));
const plan: Page = {
  id: "pg1",
  projectId: "p1",
  title: "Dunning plan",
  html: "<h1>x</h1>",
  revision: 3,
  ticket: { id: "t2", key: "T-2" },
  chats: [],
  files: [],
  createdBy: null,
  updatedBy: null,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb: async (name: string) => {
    if (name === "projects.list") return { projects: [{ id: "p1", name: "billing" }] };
    if (name === "pages.list") {
      const { html, ...summary } = plan;
      return { pages: [{ ...summary, size: html.length }] };
    }
    return {};
  },
  listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
    hub.listeners.add(l.onEvent);
    return () => hub.listeners.delete(l.onEvent);
  },
}));

beforeEach(() => setMentions(pagesMentions));
afterEach(() => {
  cleanup();
  setMentions([]);
  layoutStore.closeView("right");
});

it("shows the page's live title and opens it beside the chat", async () => {
  render(
    <div data-pane="center">
      <Markdown text="Read [devhub:page/pg1](devhub:page/pg1)" />
    </div>,
  );
  const chip = await screen.findByRole("button", { name: "Open page Dunning plan" });
  fireEvent.focus(chip);
  expect(await screen.findByText("Revision")).toBeTruthy();
  expect(screen.getByText("T-2")).toBeTruthy();
  act(() => {
    for (const l of hub.listeners) {
      l({ type: "pages.saved", page: { ...plan, title: "Dunning plan v2", revision: 4 } });
    }
  });
  await screen.findByRole("button", { name: "Open page Dunning plan v2" });
  fireEvent.click(screen.getByRole("button", { name: "Open page Dunning plan v2" }));
  expect(layoutStore.getState().views.right).toEqual({
    kind: "pages.page",
    params: { projectId: "p1", id: "pg1" },
  });
});

it("says a page is gone", async () => {
  const { container } = render(<Markdown text="[old plan](devhub:page/nope)" />);
  await vi.waitFor(() =>
    expect(container.querySelector(".line-through")?.textContent).toBe("old plan"),
  );
  expect(screen.queryByRole("button")).toBeNull();
});
