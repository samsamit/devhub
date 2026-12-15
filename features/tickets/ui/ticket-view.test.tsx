// @vitest-environment happy-dom
// The ticket page without its ticket: "No such ticket" once the tickets have
// loaded, with a project's board as the next step, and the load's error (with
// Retry) when they didn't.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

type P = { id: string; name: string; path: string; hidden: boolean };
const hub = vi.hoisted(() => ({ fail: "", projects: [] as P[] }));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string) => {
      if (hub.fail && name === "tickets.list") throw new Error(hub.fail);
      return { tickets: [], projects: hub.projects, sessions: [] };
    },
    listenToHub: () => () => undefined,
  };
});

const { TicketView } = await import("./TicketView.tsx");
const { loadState } = await import("./data.ts");
const { layoutStore } = await import("@dev-hub/core/client");

const project = (id: string, name: string, hidden = false): P => ({
  id,
  name,
  path: `/w/${name}`,
  hidden,
});
const center = () => layoutStore.getState().views.center;

afterEach(() => {
  cleanup();
  loadState.set({ state: "loading" });
});

describe("the ticket page", () => {
  it("says there is no such ticket once the tickets have loaded", async () => {
    hub.fail = "";
    render(<TicketView params={{ id: "gone" }} pane="center" />);
    expect(await screen.findByText("No such ticket")).toBeTruthy();
  });

  it("offers the board as the next step, in the same pane", async () => {
    hub.fail = "";
    hub.projects = [project("p1", "dev-hub"), project("p2", "old", true)];
    render(<TicketView params={{ id: "gone" }} pane="center" />);
    fireEvent.click(await screen.findByRole("button", { name: "Open the board of dev-hub" }));
    expect(center()).toEqual({ kind: "tickets.board", params: { projectId: "p1" } });
  });

  it("asks which board when there are several projects", async () => {
    hub.fail = "";
    hub.projects = [project("p1", "dev-hub"), project("p2", "guild")];
    render(<TicketView params={{ id: "gone" }} pane="center" />);
    const trigger = await screen.findByRole("button", { name: "Open a board" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "guild" }));
    expect(center()).toEqual({ kind: "tickets.board", params: { projectId: "p2" } });
  });

  it("shows the load's error with Retry, not 'No such ticket'", async () => {
    hub.fail = "the server is down";
    render(<TicketView params={{ id: "gone" }} pane="center" />);
    expect(await screen.findByText("Tickets didn't load")).toBeTruthy();
    expect(screen.getByText("The server is down.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("No such ticket")).toBeNull();
    expect(screen.queryByRole("button", { name: /board/ })).toBeNull();
  });
});
