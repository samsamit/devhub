// @vitest-environment happy-dom
// Setting proposals in the browser: the store follows settings.proposalUpserted;
// the chat card shows what changes (commands verbatim and marked, widening
// fields marked, agent text as text), approves the revision and hash it shows,
// declines with a reason, and opens the setting's own editor; Needs you lists
// waiting proposals; the project's part lists its own.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { fromItems, setProposalEditors } from "@dev-hub/core/client";
import type { Proposal } from "../contract.ts";
import {
  applyProposalEvent,
  loadState,
  proposalStore,
  proposalsOf,
  retryProposals,
  startLoading,
} from "./data.ts";
import { waitingOf } from "./needs-you.tsx";
import { ProjectProposals } from "./ProjectProposals.tsx";
import { FieldChange, visible } from "./ProposalBody.tsx";
import { ProposalCard } from "./ProposalCard.tsx";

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
  };
});

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  id: "pr1",
  projectId: "p1",
  calls: [
    {
      verb: "workspaces.setSetting",
      input: { projectId: "p1", kind: "custom", custom: ["/usr/bin/pnpm", "workspace"] },
    },
  ],
  reason: "Tickets need their own worktree. <b>not bold</b>",
  status: "waiting",
  revision: 1,
  hash: "h1",
  shown: [
    {
      verb: "workspaces.setSetting",
      title: "Workspace setting",
      fields: [
        { label: "Kind", current: "none", proposed: "custom", kind: "text", widens: false },
        {
          label: "Custom command",
          current: null,
          proposed: "/usr/bin/pnpm workspace",
          kind: "command",
          widens: false,
          pin: "abc",
        },
        { label: "Branch", current: "{key}", proposed: "{key}", kind: "text", widens: false },
      ],
    },
  ],
  proposedBy: "agent",
  proposerSession: "s1",
  proposerTitle: "Lead",
  stale: null,
  declineReason: null,
  supersededBy: null,
  results: null,
  createdAt: "2026-12-14T09:00:00.000Z",
  updatedAt: "2026-12-14T09:00:00.000Z",
  expiresAt: "2099-12-21T09:00:00.000Z",
  decidedAt: null,
  ...over,
});

const done = (p: Proposal) => ({
  status: "done" as const,
  input: {},
  result: JSON.stringify({ proposal: p }),
});

beforeEach(() => {
  hub.calls.length = 0;
  hub.verbs.clear();
  hub.verbs.set("settings.proposals", async () => ({ proposals: [] }));
  hub.verbs.set("projects.list", async () => ({ projects: [{ id: "p1", name: "acme" }] }));
  proposalStore.reset(fromItems([], (p: Proposal) => p.id));
  loadState.set({ state: "loading" });
  setProposalEditors(new Map());
});
afterEach(cleanup);

/** The store holds it, as once the proposals have loaded: only then the card acts. */
const inStore = (p: Proposal) => {
  hub.verbs.set("settings.proposals", async () => ({ proposals: [p] }));
};

const emit = (event: { type: string }) => act(() => hub.listeners.forEach((l) => l(event)));

describe("the store", () => {
  it("follows settings.proposalUpserted and orders a project's proposals waiting first", () => {
    const a = proposal({ id: "a", status: "approved", decidedAt: "2026-12-14T10:00:00.000Z" });
    const b = proposal({ id: "b" });
    let state = fromItems<Proposal>([], (p) => p.id);
    state = applyProposalEvent(state, { type: "settings.proposalUpserted", proposal: a } as never);
    state = applyProposalEvent(state, { type: "settings.proposalUpserted", proposal: b } as never);
    expect(proposalsOf(state, "p1").map((p) => p.id)).toEqual(["b", "a"]);
    expect(waitingOf(state).map((e) => e.id)).toEqual(["b"]);
  });
});

describe("the chat card", () => {
  it("shows what changes: commands verbatim and marked, unchanged fields as staying", async () => {
    render(<ProposalCard {...done(proposal())} />);
    expect(await screen.findByText("Workspace setting")).toBeTruthy();
    expect(screen.getByText("/usr/bin/pnpm workspace").tagName).toBe("CODE");
    expect(screen.getByText("Runs on your machine")).toBeTruthy();
    expect(screen.getByText("unchanged")).toBeTruthy();
    expect(screen.getByText(/From the session “Lead”/)).toBeTruthy();
    // Agent text is text: the markup shows as written.
    expect(screen.getByText(/<b>not bold<\/b>/)).toBeTruthy();
    expect(document.querySelector("b")).toBeNull();
  });

  it("marks a field that widens what agents may do", () => {
    const p = proposal({
      shown: [
        {
          verb: "schedules.update",
          title: 'Schedule "Cleanup"',
          fields: [
            {
              label: "Permission mode",
              current: "default",
              proposed: "auto",
              kind: "text",
              widens: true,
            },
          ],
        },
      ],
    });
    render(<ProposalCard {...done(p)} />);
    expect(screen.getByText("Widens what agents may do")).toBeTruthy();
  });

  it("approves the revision and hash it shows, and shows a refusal", async () => {
    hub.verbs.set("settings.approve", async () => {
      throw new Error("a current value changed since the proposal was shown");
    });
    inStore(proposal({ revision: 3, hash: "h3" }));
    render(<ProposalCard {...done(proposal({ revision: 3, hash: "h3" }))} />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/changed since/));
    expect(hub.calls.find(([n]) => n === "settings.approve")![1]).toEqual({
      projectId: "p1",
      proposalId: "pr1",
      revision: 3,
      hash: "h3",
    });
  });

  it("follows the live proposal: decided, it shows the outcome and no actions", async () => {
    render(<ProposalCard {...done(proposal())} />);
    emit({
      type: "settings.proposalUpserted",
      proposal: proposal({
        status: "approved",
        results: [{ verb: "workspaces.setSetting", status: "applied" }],
      }),
    } as never);
    await waitFor(() => expect(screen.getByText("Approved")).toBeTruthy());
    expect(screen.getByText("Applied")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("can't approve a stale proposal, and says why", () => {
    render(<ProposalCard {...done(proposal({ stale: "its agent must revise it" }))} />);
    expect(
      screen.getByText(/Can't be approved as it stands: its agent must revise it/),
    ).toBeTruthy();
    expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("declines with the person's reason", async () => {
    hub.verbs.set("settings.decline", async () => ({ proposal: proposal({ status: "declined" }) }));
    inStore(proposal());
    render(<ProposalCard {...done(proposal())} />);
    fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
    fireEvent.change(await screen.findByLabelText("Reason (optional)"), {
      target: { value: "Keep plan." },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Decline" }).at(-1)!);
    await waitFor(() =>
      expect(hub.calls.find(([n]) => n === "settings.decline")![1]).toEqual({
        projectId: "p1",
        proposalId: "pr1",
        reason: "Keep plan.",
      }),
    );
  });

  it("shows the call's own copy read-only until the store has the proposal", async () => {
    inStore(proposal());
    render(<ProposalCard {...done(proposal())} />);
    // Loading: the transcript's copy may be stale, so nothing can be approved.
    const approve = () => screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement;
    expect(approve().disabled).toBe(true);
    expect(screen.getByText("Workspace setting")).toBeTruthy();
    await waitFor(() => expect(approve().disabled).toBe(false));
  });

  it("stays read-only when the proposals can't be loaded", async () => {
    hub.verbs.delete("settings.proposals");
    render(<ProposalCard {...done(proposal())} />);
    await waitFor(() => expect(loadState.get().state).toBe("error"));
    expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("offers Edit only where the setting's feature registers an editor, with the proposed input", async () => {
    inStore(proposal());
    const open = vi.fn();
    const { rerender } = render(<ProposalCard {...done(proposal())} />);
    await screen.findByRole("button", { name: "Approve" });
    expect(screen.queryByRole("button", { name: "Edit…" })).toBeNull();
    act(() => setProposalEditors(new Map([["workspaces.setSetting", open]])));
    rerender(<ProposalCard {...done(proposal())} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit…" }));
    expect(open).toHaveBeenCalledWith(proposal().calls[0]!.input);
  });
});

describe("the loader", () => {
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };

  it("keeps an event that arrives while the snapshot loads, and drops an older one", async () => {
    const snapshot = deferred<{ proposals: Proposal[] }>();
    hub.verbs.set("settings.proposals", () => snapshot.promise);
    const stop = startLoading();
    emit({
      type: "settings.proposalUpserted",
      proposal: proposal({ id: "new", updatedAt: "2026-12-14T10:00:00.000Z" }),
    } as never);
    emit({
      type: "settings.proposalUpserted",
      proposal: proposal({
        id: "seen",
        status: "withdrawn",
        updatedAt: "2026-12-14T08:00:00.000Z",
      }),
    } as never);
    await act(async () => {
      snapshot.resolve({
        proposals: [proposal({ id: "seen", updatedAt: "2026-12-14T09:00:00.000Z" })],
      });
    });
    await waitFor(() => expect(loadState.get().state).toBe("ready"));
    const items = proposalStore.getState().items;
    expect(items.get("new")?.status).toBe("waiting");
    expect(items.get("seen")?.status).toBe("waiting");
    stop();
  });

  it("lets only the latest of overlapping reloads apply", async () => {
    const first = deferred<{ proposals: Proposal[] }>();
    const second = deferred<{ proposals: Proposal[] }>();
    const answers = [first, second];
    hub.verbs.set("settings.proposals", () => answers.shift()!.promise);
    const stop = startLoading();
    act(() => retryProposals());
    await act(async () => second.resolve({ proposals: [proposal({ id: "latest" })] }));
    await waitFor(() => expect(loadState.get().state).toBe("ready"));
    await act(async () => first.resolve({ proposals: [proposal({ id: "stale" })] }));
    expect([...proposalStore.getState().items.keys()]).toEqual(["latest"]);
    stop();
  });
});

describe("the project's part", () => {
  it("lists the project's proposals, waiting first, and says when there are none", async () => {
    hub.verbs.set("settings.proposals", async () => ({
      proposals: [
        proposal({ id: "old", status: "declined", declineReason: "No." }),
        proposal({ id: "new" }),
        proposal({ id: "other", projectId: "p2" }),
      ],
    }));
    const { container } = render(<ProjectProposals project="p1" />);
    await waitFor(() => expect(screen.getByText("Waiting", { selector: "h3" })).toBeTruthy());
    expect(
      [...container.querySelectorAll("[data-proposal]")].map((e) =>
        e.getAttribute("data-proposal"),
      ),
    ).toEqual(["new", "old"]);
    cleanup();
    render(<ProjectProposals project="p9" />);
    expect(await screen.findByText("No setting proposals")).toBeTruthy();
  });
});

describe("a value on the card", () => {
  it("shows characters that can't be seen, and keeps line breaks and tabs", () => {
    expect(visible("rm‮ fdp​\u001b[0m\n\tok")).toBe("rm\\u{202E} fdp\\u{200B}\\u{1B}[0m\n\tok");
  });

  it("shows a field's note and every line of a long value, unfolded", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    render(
      <FieldChange
        field={{
          label: "hooks",
          current: lines.join("\n"),
          proposed: [...lines, "added"].join("\n"),
          kind: "command",
          widens: true,
          note: "Files it reads aren't pinned.",
        }}
      />,
    );
    expect(screen.getByText("Files it reads aren't pinned.")).toBeTruthy();
    expect(screen.getByText("line 0")).toBeTruthy();
    expect(screen.queryByText(/unchanged lines/)).toBeNull();
  });
});
