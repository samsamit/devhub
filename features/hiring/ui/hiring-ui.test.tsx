// @vitest-environment happy-dom
// Hiring in the browser: the store follows hiring.upserted; the chat card
// shows a call's candidate and hires only the revision it showed; the
// Hirings page hires with the destination, the dropped fields and the
// current file the person saw, and refuses to hire a revision they haven't.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Candidate } from "../contract.ts";
import { CandidateCard } from "./CandidateCard.tsx";
import { applyCandidate, candidateStore, entryStore, recruiterState } from "./data.ts";
import { HiringGuide } from "./HiringGuide.tsx";
import { getSettings, openSettings, openView, treeExpansion } from "@dev-hub/core/client";
import type { ThreadEntry } from "../contract.ts";
import { HiringRow } from "./HiringRow.tsx";
import { candidatesContext, chatPins, focusRecruiterChat, storedPins } from "./chat.ts";
import { MessageNote } from "./MessageNote.tsx";
import { RecruiterView } from "./RecruiterChat.tsx";
import { HIRED_SECTION, HiringView } from "./HiringView.tsx";
import { ProjectHirings } from "./ProjectHirings.tsx";
import { candidatesKind, DeckCandidate, waitingOf } from "./needs-you.tsx";
import { fromItems } from "@dev-hub/core/client";

const hub = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  verbs: new Map<string, (input: unknown) => Promise<unknown>>(),
  listeners: new Set<(event: { type: string }) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: (name: string, input: unknown) => {
      hub.calls.push([name, input]);
      return hub.verbs.get(name)?.(input) ?? Promise.reject(new Error(`no ${name}`));
    },
    listenToHub: (l: { onEvent: (event: { type: string }) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
    openView: vi.fn(),
  };
});

const FILE = "---\nname: builder\ndescription: Builds\ntools: Bash\n---\n\nYou build.\n";

const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  id: "c1",
  projectId: "p1",
  name: "builder",
  description: "Builds",
  model: null,
  effort: null,
  content: FILE,
  reason: "No builder yet.",
  to: "library",
  status: "waiting",
  revision: 1,
  asks: [{ field: "tools", value: "Bash", note: null }],
  proposedBy: "agent",
  declineReason: null,
  hiresAs: "dev-hub:builder",
  hiredAs: null,
  createdAt: "2026-12-03T10:00:00.000Z",
  updatedAt: "2026-12-03T10:00:00.000Z",
  decidedAt: null,
  requestId: null,
  ...over,
});

const hired = (c: Candidate) => ({ candidate: { ...c, status: "hired", hiredAs: c.hiresAs } });

beforeEach(() => {
  hub.calls = [];
  hub.verbs.set("hiring.list", async () => ({ candidates: [candidate()] }));
  hub.verbs.set("projects.list", async () => ({ projects: [{ id: "p1", name: "alpha" }] }));
  hub.verbs.set("hiring.get", async () => ({
    candidate: candidate(),
    current: null,
    problem: null,
  }));
  hub.verbs.set("hiring.hire", async () => hired(candidate()));
  hub.verbs.set("hiring.thread", async () => ({ entries: [] }));
  hub.verbs.set("hiring.requests", async () => ({ requests: [] }));
  hub.verbs.set("hiring.recruiter", async () => ({ sessionId: "rec1" }));
});
afterEach(() => {
  cleanup();
  hub.verbs.clear();
  candidateStore.reset(fromItems([], (c: Candidate) => c.id));
  entryStore.reset(fromItems([], (e: ThreadEntry) => e.id));
  recruiterState.set(undefined);
  vi.mocked(openView).mockClear();
  treeExpansion.forget([HIRED_SECTION]);
});

const entry = (over: Partial<ThreadEntry> = {}): ThreadEntry => ({
  id: "e1",
  candidateId: "c1",
  revision: 1,
  author: "person",
  sessionId: null,
  part: "tools",
  quote: "tools: Bash",
  text: "Why Bash?",
  createdAt: "2026-12-03T11:00:00.000Z",
  ...over,
});

const update = (c: Candidate) =>
  act(() => {
    candidateStore.dispatch({ type: "hiring.upserted", candidate: c });
    candidateStore.flush();
  });

const hireCall = () => hub.calls.find(([name]) => name === "hiring.hire")?.[1];

describe("the store", () => {
  it("puts each upserted candidate under its id", () => {
    const state = applyCandidate(
      fromItems([], (c: Candidate) => c.id),
      {
        type: "hiring.upserted",
        candidate: candidate(),
      },
    );
    expect(state.items.get("c1")?.name).toBe("builder");
    expect(applyCandidate(state, { type: "other.event" })).toBe(state);
  });
});

describe("the chat card", () => {
  const result = JSON.stringify({ candidate: candidate() });

  it("shows nothing while the call runs", () => {
    const { container } = render(<CandidateCard input={{}} result={null} status="running" />);
    expect(container.textContent).toBe("");
  });

  it("shows the candidate with what it asks for, and hires the revision it showed", async () => {
    render(<CandidateCard input={{}} result={result} status="done" />);
    expect(screen.getByText("Candidate: builder")).toBeTruthy();
    expect(screen.getByText("Asks for: tools")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hire" }));
    expect(await screen.findByText("You grant what it asks for:")).toBeTruthy();
    const confirm = () => screen.getAllByRole("button", { name: "Hire" }).at(-1)!;
    await waitFor(() => expect(confirm().hasAttribute("disabled")).toBe(false));
    // The proposer revises it while the dialog is open: Hire stops.
    update(candidate({ revision: 2 }));
    expect(screen.getByText(/revised it since this opened/)).toBeTruthy();
    expect(confirm().hasAttribute("disabled")).toBe(true);
    expect(hireCall()).toBeUndefined();
  });

  it("hires as shown", async () => {
    render(<CandidateCard input={{}} result={result} status="done" />);
    fireEvent.click(screen.getByRole("button", { name: "Hire" }));
    const confirm = () => screen.getAllByRole("button", { name: "Hire" }).at(-1)!;
    await waitFor(() => expect(confirm().hasAttribute("disabled")).toBe(false));
    fireEvent.click(confirm());
    await waitFor(() =>
      expect(hireCall()).toEqual({
        projectId: "p1",
        candidateId: "c1",
        revision: 1,
        to: "library",
      }),
    );
  });
});

describe("Needs you (T-37)", () => {
  it("lists every waiting candidate, oldest first, and keeps the list while it stands", () => {
    const state = fromItems(
      [
        candidate({ id: "late", createdAt: "2026-12-03T11:00:00Z", projectId: "p2" }),
        candidate({ id: "done", status: "hired" }),
        candidate({ id: "early", createdAt: "2026-12-03T09:00:00Z" }),
      ],
      (c) => c.id,
    );
    const first = waitingOf(state);
    expect(first).toEqual([
      { id: "early", since: "2026-12-03T09:00:00Z" },
      { id: "late", since: "2026-12-03T11:00:00Z" },
    ]);
    expect(waitingOf(state, first)).toBe(first);
  });

  it("loads the candidates while listened to and drops one once hired", async () => {
    const off = candidatesKind.subscribe(() => {});
    await waitFor(() => expect(candidatesKind.read().map((e) => e.id)).toEqual(["c1"]));
    update(candidate({ status: "hired", hiredAs: "dev-hub:builder" }));
    expect(candidatesKind.read()).toEqual([]);
    off();
  });

  it("the deck's card hires as the person's confirmed click, leaving right, and Review opens Hirings", async () => {
    const onAnswering = vi.fn();
    const onOpen = vi.fn();
    candidateStore.reset(fromItems([candidate()], (c) => c.id));
    render(
      <DeckCandidate
        id="c1"
        gone={null}
        onAnswering={onAnswering}
        onFailed={vi.fn()}
        onOpen={onOpen}
      />,
    );
    expect(screen.getByText("Candidate: builder")).toBeTruthy();
    expect(await screen.findByText("Proposed in alpha")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(onOpen).toHaveBeenCalledWith({ kind: "hiring", params: { id: "c1" } });
    fireEvent.click(screen.getByRole("button", { name: "Hire" }));
    expect(onAnswering).not.toHaveBeenCalled();
    const confirm = () => screen.getAllByRole("button", { name: "Hire" }).at(-1)!;
    await waitFor(() => expect(confirm().hasAttribute("disabled")).toBe(false));
    fireEvent.click(confirm());
    expect(onAnswering).toHaveBeenCalledWith("right");
    await waitFor(() => expect(hireCall()).toMatchObject({ candidateId: "c1", revision: 1 }));
  });
});

describe("the Hirings page", () => {
  const show = () => render(<HiringView params={{ id: "c1" }} pane="center" />);

  it("names each candidate's project, and follows a rename", async () => {
    show();
    expect(await screen.findByText(/^alpha/)).toBeTruthy();
    act(() => {
      for (const l of hub.listeners) {
        l({ type: "projects.updated", project: { id: "p1", name: "Alpha app" } } as never);
      }
    });
    expect(await screen.findByText(/^Alpha app/)).toBeTruthy();
  });

  it("hires with the destination and the fields the person left out", async () => {
    show();
    expect(await screen.findByText("No builder yet.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Hire to"), { target: { value: "personal" } });
    fireEvent.click(screen.getByRole("checkbox"));
    const hire = () => screen.getByRole("button", { name: "Hire" });
    await waitFor(() => expect(hire().hasAttribute("disabled")).toBe(false));
    fireEvent.click(hire());
    await waitFor(() =>
      expect(hireCall()).toEqual({
        projectId: "p1",
        candidateId: "c1",
        revision: 1,
        to: "personal",
        drop: ["tools"],
      }),
    );
  });

  it("shows a change as a diff and hires it replacing the file the person saw", async () => {
    const old = FILE.replace("You build.", "You built.");
    hub.verbs.set("hiring.get", async () => ({
      candidate: candidate(),
      current: { path: "/lib/agents/builder.md", content: old },
      problem: null,
    }));
    show();
    const hire = await screen.findByRole("button", { name: "Hire the change" });
    expect(screen.getByRole("tab", { name: "Change" })).toBeTruthy();
    fireEvent.click(hire);
    await waitFor(() =>
      expect(hireCall()).toMatchObject({ revision: 1, replacing: old, to: "library" }),
    );
  });

  it("keeps hiring the revision on screen when the proposer revises it", async () => {
    show();
    expect(await screen.findByText("No builder yet.")).toBeTruthy();
    update(candidate({ revision: 2, content: FILE.replace("You build.", "You run Bash.") }));
    expect(screen.getByText("The proposer revised it")).toBeTruthy();
    const hire = () => screen.getByRole("button", { name: "Hire" });
    await waitFor(() => expect(hire().hasAttribute("disabled")).toBe(false));
    fireEvent.click(hire());
    await waitFor(() => expect(hireCall()).toMatchObject({ revision: 1 }));
    expect(hireCall()).not.toHaveProperty("content");
  });
});

describe("the Hirings page's Hired section (T-108)", () => {
  const twoHired = async () => {
    hub.verbs.set("hiring.list", async () => ({
      candidates: [
        candidate(),
        candidate({ id: "c2", name: "tester", status: "hired", hiredAs: "dev-hub:tester" }),
        candidate({ id: "c3", name: "writer", status: "hired", hiredAs: "dev-hub:writer" }),
      ],
    }));
  };
  const hiredToggle = () => screen.getByRole("button", { name: /Hired · 2/ });

  it("starts collapsed, still lists the hired candidate on screen, and remembers the toggle", async () => {
    await twoHired();
    const { unmount } = render(<HiringView params={{ id: "c2" }} pane="center" />);
    expect(await screen.findByRole("button", { name: /Hired · 2/ })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Candidates" });
    expect(hiredToggle().getAttribute("aria-expanded")).toBe("false");
    expect(within(nav).getByText("tester")).toBeTruthy();
    expect(within(nav).queryByText("writer")).toBeNull();
    fireEvent.click(hiredToggle());
    expect(within(nav).getByText("writer")).toBeTruthy();
    unmount();
    render(<HiringView params={{ id: "c1" }} pane="center" />);
    expect(hiredToggle().getAttribute("aria-expanded")).toBe("true");
  });
});

describe("Project settings → Hiring candidates (T-108)", () => {
  it("lists only this project's candidates, and each opens on the Hirings page", async () => {
    hub.verbs.set("hiring.list", async () => ({
      candidates: [
        candidate({ id: "c2", name: "tester", status: "hired", hiredAs: "dev-hub:tester" }),
        candidate({ createdAt: "2026-12-01T10:00:00.000Z" }),
        candidate({ id: "c9", name: "elsewhere", projectId: "p2" }),
      ],
    }));
    openSettings();
    render(<ProjectHirings project="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: /tester/ }));
    // Waiting first, though older; another project's candidate not at all.
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "builderWaiting for you",
      "testerHired",
    ]);
    expect(openView).toHaveBeenLastCalledWith({ kind: "hiring", params: { id: "c2" } }, "center");
    expect(getSettings().open).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Open Hirings" }));
    expect(openView).toHaveBeenLastCalledWith({ kind: "hiring", params: {} }, "center");
  });
});

describe("the sidebar row", () => {
  it("shows how many wait, and nothing while none do", async () => {
    const { container } = render(<HiringRow />);
    expect(await screen.findByText("1 waiting")).toBeTruthy();
    update(candidate({ status: "hired", hiredAs: "dev-hub:builder" }));
    expect(container.textContent).toBe("");
  });
});

describe("the chat with the recruiter", () => {
  const card = (c: Candidate, input: Record<string, unknown> = {}) =>
    render(<CandidateCard input={input} result={JSON.stringify({ candidate: c })} status="done" />);
  const recruiterChat = { kind: "session" as const, id: "rec1" };

  beforeEach(() => {
    localStorage.clear();
    chatPins.set({});
    hub.verbs.set("hiring.startRecruiter", async () => ({ sessionId: "rec1", started: false }));
  });

  it("opens from a candidate's card in the right pane, focused on that candidate", async () => {
    card(candidate());
    fireEvent.click(screen.getByRole("button", { name: "Chat with recruiter" }));
    await waitFor(() =>
      expect(openView).toHaveBeenCalledWith({ kind: "session", params: { id: "rec1" } }, "right"),
    );
    // Started (or found running) by the person's click.
    expect(hub.calls.map(([n]) => n)).toContain("hiring.startRecruiter");
    candidateStore.reset(fromItems([candidate()], (c) => c.id));
    expect(candidatesContext.pinned!.get(recruiterChat)).toEqual([
      {
        kind: "candidate",
        target: "c1",
        params: { project: "p1" },
        title: "Candidate builder · revision 1",
        detail: "waiting",
      },
    ]);
    // The chip names the revision the person sees: it follows a new one.
    candidateStore.reset(fromItems([candidate({ revision: 2 })], (c) => c.id));
    expect(candidatesContext.pinned!.get(recruiterChat)[0]!.title).toBe(
      "Candidate builder · revision 2",
    );
    // Only that chat has it.
    expect(candidatesContext.pinned!.get({ kind: "session", id: "other" })).toEqual([]);
  });

  it("opens from the Hirings header about every candidate, beside the page", async () => {
    render(<HiringView params={{ id: "c1" }} pane="right" />);
    const [header] = await screen.findAllByRole("banner");
    fireEvent.click(within(header).getByRole("button", { name: "Chat with recruiter" }));
    await waitFor(() =>
      expect(openView).toHaveBeenCalledWith({ kind: "session", params: { id: "rec1" } }, "center"),
    );
    expect(candidatesContext.pinned!.get(recruiterChat).map((o) => o.title)).toEqual([
      "All candidates",
    ]);
  });

  it("the chip follows its candidate's decision, and bad stored pins are dropped", () => {
    focusRecruiterChat("rec1", candidate());
    candidateStore.reset(fromItems([candidate()], (c) => c.id));
    expect(candidatesContext.pinned!.get(recruiterChat)[0]!.detail).toBe("waiting");
    candidateStore.reset(fromItems([candidate({ status: "hired" })], (c) => c.id));
    expect(candidatesContext.pinned!.get(recruiterChat)[0]!.detail).toBe("hired");
    localStorage.setItem(
      "dev-hub.hiring.chatPins",
      JSON.stringify({ "session:a": "oops", "session:b": [{ target: "c1" }, 3] }),
    );
    expect(storedPins()).toEqual({ "session:b": [{ target: "c1" }] });
  });

  it("stops the card's hire when a newer revision arrives while its dialog is open", async () => {
    const revised = candidate({ revision: 2 });
    candidateStore.reset(fromItems([revised], (c) => c.id));
    hub.verbs.set("hiring.list", async () => ({ candidates: [revised] }));
    hub.verbs.set("hiring.changes", async () => ({
      since: { revision: 1, content: FILE },
      now: { revision: 2, content: FILE },
      widened: [],
    }));
    card(revised, { note: "Second." });
    fireEvent.click(screen.getByRole("button", { name: "Hire revision 2" }));
    const confirm = () => screen.getAllByRole("button", { name: "Hire" }).at(-1)!;
    await waitFor(() => expect(confirm().hasAttribute("disabled")).toBe(false));
    update(candidate({ revision: 3 }));
    expect(screen.getByText(/revised it since this opened/)).toBeTruthy();
    expect(confirm().hasAttribute("disabled")).toBe(true);
    expect(hireCall()).toBeUndefined();
  });

  it("the person can unpin it from the chat", async () => {
    focusRecruiterChat("rec1", candidate());
    const [pinned] = candidatesContext.pinned!.get(recruiterChat);
    await candidatesContext.pinned!.unpin(pinned!, recruiterChat);
    expect(candidatesContext.pinned!.get(recruiterChat)).toEqual([]);
  });

  it("the recruiter view asks the person to start a recruiter that isn't there", async () => {
    hub.verbs.set("hiring.recruiter", async () => ({ sessionId: null }));
    render(<RecruiterView params={{ candidate: "c1", project: "p1" }} pane="right" />);
    fireEvent.click(await screen.findByRole("button", { name: "Start the recruiter" }));
    await waitFor(() =>
      expect(openView).toHaveBeenCalledWith({ kind: "session", params: { id: "rec1" } }, "right", {
        replace: true,
      }),
    );
    expect(candidatesContext.pinned!.get(recruiterChat).map((o) => o.target)).toEqual(["c1"]);
  });

  it("the recruiter view opens a running recruiter's chat without starting anything", async () => {
    render(<RecruiterView params={{}} pane="right" />);
    await waitFor(() =>
      expect(openView).toHaveBeenCalledWith({ kind: "session", params: { id: "rec1" } }, "right", {
        replace: true,
      }),
    );
    expect(hub.calls.map(([n]) => n)).not.toContain("hiring.startRecruiter");
  });

  it("shows an update's revision, its note and widened fields, and hires that revision", async () => {
    const revised = candidate({ revision: 2 });
    candidateStore.reset(fromItems([revised], (c) => c.id));
    hub.verbs.set("hiring.list", async () => ({ candidates: [revised] }));
    hub.verbs.set("hiring.changes", async () => ({
      since: { revision: 1, content: FILE },
      now: { revision: 2, content: FILE.replace("tools: Bash", "tools: Read") },
      widened: [{ field: "tools", before: "Bash", after: "Read" }],
    }));
    card(revised, { note: "Dropped Bash: it only reads." });
    expect(screen.getByText(/Dropped Bash: it only reads\./)).toBeTruthy();
    const widened = await screen.findByRole("list", { name: "Widening fields that changed" });
    expect(widened.textContent).toContain("Bash → Read");
    expect(hub.calls.find(([n]) => n === "hiring.changes")?.[1]).toEqual({
      projectId: "p1",
      candidateId: "c1",
      since: 1,
      to: 2,
    });
    fireEvent.click(screen.getByRole("button", { name: "Show the diff from revision 1" }));
    expect(screen.getByRole("button", { name: "Hide the diff" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hire revision 2" }));
    const confirm = () => screen.getAllByRole("button", { name: "Hire" }).at(-1)!;
    await waitFor(() => expect(confirm().hasAttribute("disabled")).toBe(false));
    fireEvent.click(confirm());
    await waitFor(() => expect(hireCall()).toMatchObject({ revision: 2 }));
  });

  it("an older revision's card doesn't hire: the newest one is shown elsewhere", async () => {
    candidateStore.reset(fromItems([candidate({ revision: 3 })], (c) => c.id));
    hub.verbs.set("hiring.list", async () => ({ candidates: [candidate({ revision: 3 })] }));
    hub.verbs.set("hiring.changes", async () => ({
      since: { revision: 1, content: FILE },
      now: { revision: 2, content: FILE },
      widened: [],
    }));
    card(candidate({ revision: 2 }), { note: "First try." });
    expect(screen.getByText(/Revision 3 is the newest/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hire revision 2" }).hasAttribute("disabled")).toBe(
      true,
    );
  });

  it("shows a hiring.message call as a note", () => {
    render(
      <MessageNote
        input={{}}
        status="done"
        result={JSON.stringify({
          entry: entry({ author: "recruiter", text: "Only plan?" }),
          delivered: true,
        })}
      />,
    );
    expect(screen.getByText("To the requester")).toBeTruthy();
    expect(screen.getByText("Only plan?")).toBeTruthy();
  });

  it("keeps the revisions with their notes, and the earlier thread read-only, on the page", async () => {
    const revised = candidate({ revision: 2 });
    hub.verbs.set("hiring.list", async () => ({ candidates: [revised] }));
    hub.verbs.set("hiring.revisions", async () => ({
      revisions: [
        { revision: 1, note: null, createdAt: "2026-12-03T10:00:00.000Z", widened: [] },
        {
          revision: 2,
          note: "Dropped Bash.",
          createdAt: "2026-12-03T12:00:00.000Z",
          widened: [{ field: "tools", before: "Bash", after: "Read" }],
        },
      ],
    }));
    hub.verbs.set("hiring.thread", async () => ({
      entries: [entry(), entry({ id: "e2", author: "recruiter", text: "It runs tests." })],
    }));
    render(<HiringView params={{ id: "c1" }} pane="center" />);
    const revisions = await screen.findByRole("region", { name: "Revisions" });
    expect(await within(revisions).findByText("Dropped Bash.")).toBeTruthy();
    expect(within(revisions).getByText("Proposed.")).toBeTruthy();
    const notes = await screen.findByRole("region", { name: "Notes" });
    expect(await within(notes).findByText("It runs tests.")).toBeTruthy();
    // Nothing to write there: the conversation is the chat.
    expect(screen.queryByRole("textbox", { name: "Your comment" })).toBeNull();
  });
});

describe("the hiring guide page", () => {
  it("saves the person's edit and puts the default back", async () => {
    hub.verbs.set("hiring.guide", async () => ({ text: "# Default", custom: false }));
    hub.verbs.set("hiring.setGuide", async (input) => {
      const text = (input as { text: string }).text;
      return text ? { text, custom: true } : { text: "# Default", custom: false };
    });
    render(<HiringGuide />);
    const box = await screen.findByLabelText("The guide");
    fireEvent.change(box, { target: { value: "# Ours" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(hub.calls).toContainEqual(["hiring.setGuide", { text: "# Ours" }]));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Reset to default" }).hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    await waitFor(() => expect(hub.calls).toContainEqual(["hiring.setGuide", { text: "" }]));
  });
});
