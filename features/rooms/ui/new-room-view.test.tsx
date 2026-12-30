// @vitest-environment happy-dom
// The New room form (docs/specs/room-members.md 7): a room starts at once with its
// lead; from a ticket (New room with members…) it carries the ticket, its brief in the goal.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { NewRoomView } from "./NewRoomView.tsx";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("../../../core/client/call-verb.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callVerb,
}));
const openView = vi.hoisted(() => vi.fn());
vi.mock("../../../core/client/layout.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openView,
}));

const ROLE = {
  name: "dev-hub:builder",
  description: "Builds",
  systemPrompt: "replace",
  tools: null,
  disallowedTools: null,
  model: null,
  effort: null,
  ignored: [],
  problems: [],
  path: "/lib/builder.md",
};

let leadSees: string[] = ["p1"];
beforeEach(() => {
  localStorage.clear();
  leadSees = ["p1"];
  callVerb.mockReset();
  callVerb.mockImplementation(async (name: string) => {
    if (name === "projects.list") return { projects: [{ id: "p1", name: "billing" }] };
    if (name === "rooms.roster") return { roles: [ROLE], candidates: [] };
    if (name === "lead.visible") return { projectIds: leadSees };
    if (name === "tickets.get") {
      return { ticket: { key: "T-9", title: "Export" }, brief: "# T-9 Export brief" };
    }
    if (name === "rooms.create") return { room: { id: "r1" } };
    return new Promise(() => {});
  });
});
afterEach(cleanup);

it("works a ticket in a room: its title and brief start the form, the room carries it", async () => {
  render(<NewRoomView params={{ projectId: "p1", ticketId: "t9" }} pane="center" />);
  expect(await screen.findByText(/T-9 Export/)).toBeTruthy();
  await waitFor(() =>
    expect((screen.getByLabelText("Goal") as HTMLTextAreaElement).value).toContain(
      "# T-9 Export brief",
    ),
  );
  expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Export");
  // The form starts with one member of the first role; its part is the person's.
  fireEvent.change(await screen.findByLabelText("Member 1 part"), {
    target: { value: "Build it." },
  });
  const start = screen.getByRole("button", { name: "Start the room" }) as HTMLButtonElement;
  await waitFor(() => expect(start.disabled).toBe(false));
  fireEvent.click(start);
  await waitFor(() =>
    expect(callVerb).toHaveBeenCalledWith("rooms.create", {
      projectId: "p1",
      title: "Export",
      goal: expect.stringContaining("# T-9 Export brief"),
      members: [{ name: "builder", role: "dev-hub:builder", part: "Build it." }],
      ticketId: "t9",
    }),
  );
  await waitFor(() => expect(openView).toHaveBeenCalled());
});

it("starts a room with no members; not while the lead can't see the project", async () => {
  leadSees = [];
  render(<NewRoomView params={{}} pane="center" />);
  expect(await screen.findByText(/the lead can't see this project/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "T" } });
  fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "G" } });
  expect(
    (screen.getByRole("button", { name: "Start the room" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});
