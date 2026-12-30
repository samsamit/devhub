// @vitest-environment happy-dom
// Session and request mentions (docs/specs/mentions.md 3): a session id is its
// live chip and opens the transcript beside the chat; a request says what it
// asks and Answer opens the Needs you deck on its card, answering nothing.

import { layoutStore, setMentions } from "@dev-hub/core/client";
import { Markdown } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { asks, sessionsMentions } from "./mentions.tsx";
import { cardFor } from "./NeedsYou.tsx";

const callVerb = vi.hoisted(() => vi.fn());
const openAt = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  listenToHub: () => () => {},
}));
vi.mock("./NeedsYou.tsx", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./NeedsYou.tsx")>()),
  openNeedsYouAt: openAt,
}));

const S1 = "5cb41e2d-f3de-4d8d-adc2-e25169685e4d";
const S2 = "94de431e-7d44-4dfd-a016-854a9d0bc108";
const session = (id: string, title: string, status: string) => ({
  id,
  title,
  status,
  projectId: "p1",
  parentId: null,
  kind: "session",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  accountId: null,
});

describe("which card a request opens on", () => {
  it("takes the session's first request, else its waiting card", () => {
    expect(cardFor("s1", ["s0/r1", "s1/waiting", "s1/r2", "s1/r3"])).toBe("s1/r2");
    expect(cardFor("s1", ["s1/waiting"])).toBe("s1/waiting");
    expect(cardFor("s9", ["s1/r2"])).toBeNull();
  });
});

describe("what a request asks, in a line", () => {
  it("is a question's heading, its first line (T-114)", () => {
    const question = (questions: { question: string }[]) =>
      ({ kind: "question", questions }) as unknown as Parameters<typeof asks>[0];
    expect(asks(question([{ question: "Merge the acme fix?\n\nIts tests pass." }]))).toBe(
      "Merge the acme fix?",
    );
    expect(asks(question([]))).toBe("A question");
  });
});

describe("the chips", () => {
  beforeEach(() => {
    setMentions(sessionsMentions);
    callVerb.mockImplementation(async (name: string) => {
      if (name === "sessions.list") {
        return {
          sessions: [
            session(S1, "Audit the dunning job", "running"),
            session(S2, "Idempotency", "waiting"),
          ],
        };
      }
      if (name === "projects.list")
        return { projects: [{ id: "p1", name: "billing", path: "/b" }] };
      if (name === "sessions.listGroups") return { groups: [] };
      if (name === "sessions.pending") {
        return {
          requests: [
            {
              sessionId: S2,
              item: {
                kind: "permission",
                id: "i1",
                requestId: "r1",
                toolName: "Edit",
                input: { file_path: "src/routes/invoices.ts" },
                status: "pending",
              },
            },
          ],
        };
      }
      if (name === "sessions.providers") return { providers: [] };
      throw new Error(`unexpected verb ${name}`);
    });
  });
  afterEach(() => {
    cleanup();
    setMentions([]);
    callVerb.mockReset();
    openAt.mockReset();
    layoutStore.closeView("right");
  });

  it("shows a session's live status and opens its transcript beside the chat", async () => {
    render(
      <div data-pane="center">
        <Markdown text={`The audit (${S1}) runs; ${S1.replace("5", "6")} is nobody.`} />
      </div>,
    );
    const chip = await screen.findByRole("button", { name: /^Open session Audit the dunning job/ });
    expect(chip.textContent).toContain("Running");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(chip);
    expect(layoutStore.getState().views.right).toEqual({ kind: "session", params: { id: S1 } });
  });

  it("says what a request asks; Answer opens the deck on it and answers nothing", async () => {
    render(<Markdown text={`[Idempotency waits](devhub:request/${S2})`} />);
    const chip = await screen.findByRole("button", {
      name: /^Answer: Edit src\/routes\/invoices.ts/,
    });
    expect(chip.textContent).toContain("Needs you");
    fireEvent.focus(chip);
    fireEvent.click(await screen.findByRole("button", { name: "Answer" }));
    expect(openAt).toHaveBeenCalledWith(S2);
    fireEvent.click(chip);
    expect(openAt).toHaveBeenCalledTimes(2);
    expect(callVerb).not.toHaveBeenCalledWith("sessions.answer", expect.anything());
  });

  it("says when nothing waits", async () => {
    render(<Markdown text={`[the audit](devhub:request/${S1})`} />);
    expect(await screen.findByText("Nothing waiting")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
