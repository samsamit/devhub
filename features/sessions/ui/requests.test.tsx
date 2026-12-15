// @vitest-environment happy-dom
// A session's waiting requests in another feature's view (docs/specs/room-one-chat.md 5.4).

import { fromItems, layoutStore } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "../chat.ts";
import { askingStore, sessionsStore } from "./data.ts";
import { fromRequests } from "./queue.ts";
import ui from "./index.tsx";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  listenToHub: () => () => {},
}));

const sessionRequests = ui.requests!.find((r) => r.on === "session")!;
const session = (id: string, parentId: string | null = null) =>
  ({
    id,
    title: `Title ${id}`,
    parentId,
    kind: parentId ? "subagent" : "session",
    agentType: parentId ? "Explore" : null,
    status: "waiting",
  }) as SessionSummary;
const permission = (requestId: string, at: string, status = "pending") =>
  ({
    kind: "permission",
    id: `i-${requestId}`,
    requestId,
    at,
    toolName: "Bash",
    input: { command: `run ${requestId}` },
    status,
  }) as ChatItem;

beforeEach(() => {
  callVerb.mockImplementation(async (name: string, input: { requestId: string }) => {
    if (name === "sessions.answer") return { item: permission(input.requestId, "", "allowed") };
    return new Promise(() => {});
  });
  sessionsStore.reset(
    fromItems([session("s1"), session("sub", "s1"), session("other")], (s) => s.id),
  );
  askingStore.reset(
    fromRequests([
      { sessionId: "s1", item: permission("r2", "2026-12-15T10:02:00Z") },
      { sessionId: "sub", item: permission("r1", "2026-12-15T10:01:00Z") },
      { sessionId: "other", item: permission("r0", "2026-12-15T10:00:00Z") },
    ]),
  );
});
afterEach(() => {
  cleanup();
  callVerb.mockReset();
  layoutStore.closeView("right");
});

it("lists a session's requests with its subagents', oldest first, the same array while unchanged", () => {
  const now = sessionRequests.read("s1");
  expect(now.map((r) => r.key)).toEqual(["sub/r1", "s1/r2"]);
  sessionsStore.reset({ ...sessionsStore.getState() });
  expect(sessionRequests.read("s1")).toBe(now);
  expect(sessionRequests.read("nobody")).toBe(sessionRequests.read("none"));
});

it("answers a request, which then leaves, and opens the session that asks", async () => {
  const { container } = render(
    <sessionRequests.Request id="s1" request="sub/r1" heading="critic needs a permission" />,
  );
  expect(container.textContent).toContain("run r1");
  expect(container.textContent).toContain("critic needs a permission");
  expect(container.textContent).toContain("Subagent · Explore");
  fireEvent.click(screen.getByRole("button", { name: "Open session Title sub" }));
  expect(layoutStore.getState().views.right).toEqual({ kind: "session", params: { id: "sub" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Allow" })));
  expect(callVerb).toHaveBeenCalledWith("sessions.answer", {
    id: "sub",
    requestId: "r1",
    decision: "allow",
  });
  await waitFor(() => expect(container.textContent).toBe(""));
  expect(sessionRequests.read("s1").map((r) => r.key)).toEqual(["s1/r2"]);
});

it("tells who listens about new and gone requests, and loads the sessions for them", () => {
  const heard = vi.fn();
  const stop = sessionRequests.subscribe(heard);
  expect(callVerb).toHaveBeenCalledWith("sessions.list", {});
  const [asking, sessions] = [askingStore, sessionsStore];
  asking.reset({ ...asking.getState() });
  expect(heard).toHaveBeenCalledTimes(1);
  sessions.reset({ ...sessions.getState() });
  expect(heard).toHaveBeenCalledTimes(2);
  stop();
  asking.reset({ ...asking.getState() });
  expect(heard).toHaveBeenCalledTimes(2);
});

it("takes a question's answer, or that the person won't", async () => {
  const question = {
    kind: "question",
    id: "i-q1",
    requestId: "q1",
    at: "2026-12-15T10:00:00Z",
    questions: [
      {
        question: "May an admin?",
        header: "Sick leave",
        multiSelect: false,
        options: [
          { label: "Yes", description: "" },
          { label: "No", description: "" },
        ],
      },
    ],
    status: "pending",
  } as unknown as ChatItem;
  const asks = () => askingStore.reset(fromRequests([{ sessionId: "s1", item: question }]));
  asks();
  expect(sessionRequests.read("s1")).toMatchObject([{ key: "s1/q1", wants: "answer" }]);
  render(<sessionRequests.Request id="s1" request="s1/q1" />);
  fireEvent.click(screen.getByRole("radio", { name: /Yes/ }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Submit" })));
  expect(callVerb).toHaveBeenCalledWith("sessions.answer", {
    id: "s1",
    requestId: "q1",
    decision: "allow",
    answers: { "May an admin?": "Yes" },
  });
  cleanup();
  asks();
  render(<sessionRequests.Request id="s1" request="s1/q1" />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Decline" })));
  expect(callVerb).toHaveBeenCalledWith("sessions.answer", {
    id: "s1",
    requestId: "q1",
    decision: "deny",
  });
});
