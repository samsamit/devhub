// @vitest-environment happy-dom
// A proposal's card (docs/specs/pr-proposals.md 4): what it shows, the person's edits and what
// Approve and Decline send, a revision that sets the edits aside, a PR that moved on, on verbs
// faked here.

import type { HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Proposal } from "../proposal-contract.ts";

const COMMIT = "a".repeat(40);
const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  head: "",
  patch: "",
  refuse: "",
  opened: [] as object[],
  threads: [] as object[],
  proposals: [] as object[],
  listeners: new Set<(e: HubEvent) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    Mention: ({ target }: { target: string }) => <span>{`session ${target}`}</span>,
    openView: (view: object) => hub.opened.push(view),
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (name === "projects.list") return { projects: [{ id: "p1", name: "shop" }] };
      if (name === "pulls.forProject") {
        return {
          status: { projectId: "p1", repo: "acme/shop", state: "ok" },
          prs: [],
          matches: [],
          matched: [],
        };
      }
      if (name === "pulls.proposals") return { proposals: hub.proposals };
      if (name === "pulls.pullRequest") {
        return {
          pr: { repo: "acme/shop", number: 12, title: "Fix the total", headOid: hub.head },
          body: "",
          timeline: [],
          threads: hub.threads,
          commits: [],
          checks: [],
          capped: [],
          readAt: "",
          stale: null,
        };
      }
      if (name === "pulls.pullRequestFiles") {
        return {
          files: [
            {
              path: "a.ts",
              previousPath: null,
              status: "modified",
              additions: 2,
              deletions: 1,
              patch: hub.patch,
            },
          ],
          capped: false,
          readAt: "",
          stale: null,
        };
      }
      if (name === "pulls.approveProposal" && hub.refuse) throw new Error(hub.refuse);
      return { proposal: {} };
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { ProposalBody, ProposalToolCard } = await import("./proposal.tsx");
const { desks, draftOf, draftProblem, sendsWords, approvedOf, setAction, setComment } =
  await import("./proposal-draft.ts");
const { prProposalsKind, waitingOf } = await import("./proposal-needs-you.tsx");
const { proposalStore, startProposals } = await import("./proposals-data.ts");
const { forgetDetails } = await import("./detail-data.ts");

const context = [
  { kind: "ctx", old: 1, new: 1, text: "a", marked: false },
  { kind: "del", old: 2, new: null, text: "b", marked: false },
  { kind: "add", old: null, new: 2, text: "c", marked: true },
] as const;

function proposal(over: Partial<Proposal> = {}): Proposal {
  return {
    id: "pp_1",
    projectId: "p1",
    repo: "acme/shop",
    number: 12,
    title: "Fix the total",
    commit: COMMIT,
    actions: [
      { kind: "comment", body: "Thanks! cc @dana" },
      {
        kind: "review",
        event: "requestChanges",
        body: "Two things.",
        comments: [
          {
            path: "a.ts",
            line: 2,
            startLine: null,
            side: "right",
            body: "Name it.",
            context: [...context],
          },
          {
            path: "a.ts",
            line: 2,
            startLine: null,
            side: "left",
            body: "Why drop b?",
            context: context.slice(0, 2).map((l) => ({ ...l, marked: l.kind === "del" })),
          },
        ],
      },
    ],
    reason: "My review.",
    status: "waiting",
    revision: 1,
    hash: "h1",
    proposedBy: "agent",
    proposerSession: "s1",
    proposerTitle: "PR #12",
    declineReason: null,
    sent: null,
    edited: false,
    head: null,
    results: null,
    createdAt: "2026-12-15T09:00:00Z",
    updatedAt: "2026-12-15T09:00:00Z",
    expiresAt: "2026-12-22T09:00:00Z",
    decidedAt: null,
    ...over,
  };
}

beforeEach(() => {
  hub.calls = [];
  hub.head = COMMIT;
  hub.patch = "@@ -1,2 +1,2 @@\n a\n-b\n+c";
  hub.proposals = [];
  hub.refuse = "";
  hub.opened = [];
  hub.threads = [];
  desks.set(new Map());
  forgetDetails();
});
afterEach(cleanup);

const approveButton = () => screen.findByRole("button", { name: /^Approve and send/ });
const sent = (name: string) => hub.calls.filter((c) => c.name === name).map((c) => c.input);

const enabled = async () =>
  waitFor(async () => expect((await approveButton()).hasAttribute("disabled")).toBe(false));
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const send = (p: Proposal) =>
  act(() => {
    for (const l of hub.listeners) {
      l({ type: "pulls.proposalUpserted", proposal: p } as unknown as HubEvent);
    }
    proposalStore.flush();
  });

it("shows each action as GitHub will, flags a mention, and sends the person's edits at the head shown", async () => {
  render(<ProposalBody proposal={proposal()} />);
  expect(screen.getByText("My review.")).toBeTruthy();
  expect(screen.getByText(/Notifies or links on GitHub/).textContent).toContain("@dana");
  expect(screen.getByText("Two things.")).toBeTruthy();
  // The commented line is marked, with its sign and number.
  const [first] = screen.getAllByRole("table", { name: /a\.ts:2/ });
  const marked = first!.querySelectorAll("[data-marked]");
  expect([...marked].map((m) => m.textContent)).toEqual(["2Marked line. + c"]);
  await enabled();
  expect(
    screen.getByText(
      /Sends as you: a review that requests changes \(2 line comments\), a comment\./,
    ),
  ).toBeTruthy();

  // Drop the comment and the old-side line comment, approve instead, and rewrite the body.
  fireEvent.click(screen.getByRole("checkbox", { name: /Send action 1/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Send line comment 2/ }));
  expect(screen.getAllByText("Won't be sent")).toHaveLength(2);
  expect(screen.getByText("Why drop b?")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Your review"), { target: { value: "approve" } });
  click("Edit the text of action 2");
  fireEvent.change(screen.getByLabelText("The text of action 2"), { target: { value: "LGTM" } });
  expect(
    screen.getByText(/Sends as you: a review that approves the PR \(1 of 2 line comments\)\./),
  ).toBeTruthy();
  fireEvent.click(await approveButton());
  await waitFor(() => expect(sent("pulls.approveProposal")).toHaveLength(1));
  expect(sent("pulls.approveProposal")[0]).toEqual({
    projectId: "p1",
    number: 12,
    proposalId: "pp_1",
    revision: 1,
    hash: "h1",
    head: COMMIT,
    actions: [
      {
        of: 1,
        kind: "review",
        event: "approve",
        body: "LGTM",
        comments: [{ of: 0, body: "Name it." }],
      },
    ],
  });
});

it("won't send an empty text, and declines with the person's reason", async () => {
  render(<ProposalBody proposal={proposal()} />);
  await enabled();
  click("Edit the text of action 1");
  fireEvent.change(screen.getByLabelText("The text of action 1"), { target: { value: " " } });
  expect(screen.getByText("Action 1 has no text.")).toBeTruthy();
  expect((await approveButton()).hasAttribute("disabled")).toBe(true);
  click("Decline");
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText(/Reason/), { target: { value: "Too harsh" } });
  fireEvent.click(dialog.getByRole("button", { name: "Decline" }));
  await waitFor(() =>
    expect(sent("pulls.declineProposal")).toEqual([
      { projectId: "p1", number: 12, proposalId: "pp_1", reason: "Too harsh" },
    ]),
  );
});

it("keeps one set of edits for every copy of the card, and a label acts on its own copy", async () => {
  const { container } = render(
    <>
      <ProposalBody proposal={proposal()} />
      <ProposalBody proposal={proposal()} place="page" />
    </>,
  );
  fireEvent.click(screen.getAllByRole("checkbox", { name: /Send action 1/ })[0]!);
  for (const box of screen.getAllByRole("checkbox", { name: /Send action 1/ })) {
    expect(box.getAttribute("data-state")).toBe("unchecked");
  }
  const ids = [...container.querySelectorAll("[id]")].map((e) => e.id);
  expect(new Set(ids).size).toBe(ids.length);
});

it("says when the PR moved on, flags the line comment whose code changed, and sets edits aside on a revision", async () => {
  hub.head = "b".repeat(40);
  // The new line 2 reads otherwise now; the old side's b is still removed.
  hub.patch = "@@ -1,2 +1,2 @@\n a\n-b\n+C";
  const { rerender, unmount } = render(<ProposalBody proposal={proposal()} />);
  expect(await screen.findByText(/the PR has new commits \(now bbbbbbb\)/)).toBeTruthy();
  const flagged = await screen.findAllByText("The code here changed since");
  expect(flagged).toHaveLength(1);
  expect(within(flagged[0]!.closest("li")!).getByText("a.ts:2")).toBeTruthy();

  fireEvent.click(screen.getByRole("checkbox", { name: /Send action 1/ }));
  const revision = proposal({ revision: 2, hash: "h2" });
  act(() => rerender(<ProposalBody proposal={revision} />));
  expect(screen.getByText(/Your edits were to an earlier revision/)).toBeTruthy();
  const first = screen.getByRole("checkbox", { name: /Send action 1/ });
  expect(first.getAttribute("data-state")).toBe("checked");
  // A click meant for the revision before can't approve this one, nor after leaving and coming back.
  expect((await approveButton()).hasAttribute("disabled")).toBe(true);
  unmount();
  const again = render(<ProposalBody proposal={revision} />);
  expect((await approveButton()).hasAttribute("disabled")).toBe(true);
  click("I've looked");
  again.unmount();
  render(<ProposalBody proposal={revision} />);
  await enabled();
  fireEvent.click(await approveButton());
  await waitFor(() => expect(sent("pulls.approveProposal")).toHaveLength(1));
  expect(sent("pulls.approveProposal")[0]).toMatchObject({
    revision: 2,
    hash: "h2",
    head: "b".repeat(40),
  });
});

it("keeps the edits on a refusal, reads the PR again, and sends the new head after a fresh look", async () => {
  const onFailed = vi.fn();
  render(<ProposalBody proposal={proposal()} onFailed={onFailed} />);
  await enabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /Send action 1/ }));
  hub.refuse = "the PR has new commits";
  hub.head = "b".repeat(40);
  fireEvent.click(await approveButton());
  expect((await screen.findByRole("alert")).textContent).toBe("The PR has new commits.");
  expect(onFailed).toHaveBeenCalledWith("The PR has new commits.");
  hub.refuse = "";
  fireEvent.click(await screen.findByRole("button", { name: "I've looked" }));
  await enabled();
  fireEvent.click(await approveButton());
  await waitFor(() => expect(sent("pulls.approveProposal")).toHaveLength(2));
  expect(sent("pulls.approveProposal")[1]).toMatchObject({
    head: "b".repeat(40),
    actions: [{ of: 1 }],
  });
});

it("a chat's card finds its proposal from an answer cut short, and waits for how it stands", async () => {
  const props = (result: string | null, status = "done") =>
    ({ result, status }) as unknown as Parameters<typeof ProposalToolCard>[0];
  hub.proposals = [proposal({ revision: 2, hash: "h2" })];
  const cut = `${JSON.stringify({ proposal: proposal() }).slice(0, 300)}\n… (9000 more characters)`;
  render(<ProposalToolCard {...props(cut)} />);
  expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
  await enabled();
  expect(screen.getByText(/revision 2/)).toBeTruthy();
  click("Open PR #12");
  expect(hub.opened).toEqual([{ kind: "pulls.pr", params: { repo: "acme/shop", number: "12" } }]);
  cleanup();
  const { container } = render(<ProposalToolCard {...props("Refused: no", "error")} />);
  expect(container.textContent).toBe("");
});

it("the store keeps an event that arrives during its load, and drops an older copy", async () => {
  const at = (n: number) => `2026-12-15T09:00:0${n}Z`;
  hub.proposals = [proposal({ updatedAt: at(1) })];
  const stop = startProposals();
  send(proposal({ status: "declined", updatedAt: at(3) }));
  await waitFor(() => expect(proposalStore.getState().items.get("pp_1")?.status).toBe("declined"));
  await act(async () => {});
  send(proposal({ updatedAt: at(2) }));
  expect(proposalStore.getState().items.get("pp_1")?.status).toBe("declined");
  stop();
});

it("Needs you lists the waiting ones oldest first, and keeps a send that failed until Done", async () => {
  const p = (id: string, over: Partial<Proposal>) => proposal({ id, ...over });
  const state = (...all: Proposal[]) => ({
    items: new Map(all.map((x) => [x.id, x])),
    ids: all.map((x) => x.id),
  });
  const now = state(
    p("b", { createdAt: "2026-12-15T10:00:00Z" }),
    p("a", {}),
    p("c", { status: "sending" }),
    p("d", { status: "declined" }),
  );
  const items = waitingOf(now);
  expect(items.map((i) => i.id)).toEqual(["a", "b"]);
  expect(waitingOf(now, new Set(), items)).toBe(items);

  hub.proposals = [proposal()];
  const stop = prProposalsKind.subscribe(() => {});
  const card = {
    id: "pp_1",
    gone: null,
    onAnswering: vi.fn(),
    onFailed: vi.fn(),
    onOpen: vi.fn(),
  };
  const { rerender } = render(<prProposalsKind.Card {...card} />);
  await enabled();
  rerender(<prProposalsKind.Card {...card} gone="withdrawn" />);
  expect((await approveButton()).hasAttribute("disabled")).toBe(true);
  rerender(<prProposalsKind.Card {...card} />);
  fireEvent.click(await approveButton());
  const later = { updatedAt: "2026-12-15T11:00:00Z" };
  send(proposal({ status: "sending", ...later }));
  expect(prProposalsKind.read()).toHaveLength(1);
  send(
    proposal({
      status: "approved",
      results: [{ of: 0, status: "failed", url: null, error: "no" }],
      ...later,
    }),
  );
  expect(prProposalsKind.read()).toHaveLength(1);
  expect(screen.getByText("Not everything was sent.")).toBeTruthy();
  click("Done");
  expect(prProposalsKind.read()).toHaveLength(0);
  expect(prProposalsKind.gone!("pp_1")).toBe("answered");
  stop();
});

it("says what came on a thread since the proposal, and shows a text whole when GitHub hides part of it", async () => {
  const thread = { path: "a.ts", line: 3, resolved: false, last: { author: "bob", body: "Why?" } };
  hub.threads = [
    {
      id: "t1",
      resolved: false,
      comments: [{ body: "Why?" }, { author: { login: "bob" }, body: "Still broken" }],
    },
  ];
  const body = '<b title="<">\nNever again.\n</b>';
  render(
    <ProposalBody
      proposal={proposal({
        actions: [
          { kind: "resolve", threadId: "t1", resolved: true, thread },
          { kind: "comment", body },
        ],
      })}
    />,
  );
  expect(await screen.findByText("bob: Still broken")).toBeTruthy();
  expect(screen.getByText("The exact text:").nextSibling!.textContent).toBe(body);
});

// Each hid its last words from the preview while it was drawn block by block or tags redrawn.
it.each([
  "Looks good.[^1]\n\n[^1]: NEVER again.",
  "- ```\n\n  <div>NEVER again.</div>\n  ```",
  "```\nok\n```js\n\n<div>NEVER again.</div>\n```",
  'Looks good. \\<img src="https://github.com/a" title="NEVER again.">',
])("shows every word that goes: %j", (body) => {
  const { container } = render(
    <ProposalBody proposal={proposal({ actions: [{ kind: "comment", body }] })} />,
  );
  expect(container.textContent).toContain("NEVER again.");
});

it("a draft says what it sends, and why it can't", () => {
  const thread = { path: "a.ts", line: 3, resolved: false, last: null };
  const p = proposal({
    actions: [
      proposal().actions[1]!,
      { kind: "reply", threadId: "t1", body: "Yes.", thread },
      { kind: "resolve", threadId: "t1", resolved: false, thread },
    ],
  });
  const d = draftOf(p);
  expect(sendsWords(p, approvedOf(p, d))).toBe(
    "a review that requests changes (2 line comments), a reply, a thread reopened",
  );
  expect(approvedOf(p, d).slice(1)).toEqual([
    { of: 1, kind: "reply", body: "Yes." },
    { of: 2, kind: "resolve" },
  ]);
  const none = [0, 1, 2].reduce((x, of) => setAction(x, of, { keep: false }), d);
  expect(draftProblem(p, none)).toMatch(/Keep at least one/);
  const bare = setAction(d, 0, { body: "" });
  expect(draftProblem(p, bare)).toMatch(/needs a body/);
  expect(draftProblem(p, setAction(bare, 0, { event: "approve" }))).toBeNull();
  expect(draftProblem(p, setComment(d, 0, 1, { body: " " }))).toMatch(/line comment 2 has no text/);
});

it("shows what an approval sent, with its links and what was left out, and no actions", () => {
  render(
    <ProposalBody
      proposal={proposal({
        status: "approved",
        edited: true,
        sent: [
          {
            of: 1,
            kind: "review",
            event: "approve",
            body: "LGTM",
            comments: [],
          },
        ],
        results: [
          { of: 1, status: "sent", url: "https://github.com/acme/shop/pull/12#r1", error: null },
        ],
      })}
    />,
  );
  expect(screen.getByRole("link", { name: "on GitHub" }).getAttribute("href")).toMatch(/#r1$/);
  // What went, not what was proposed.
  expect(screen.getByText("LGTM")).toBeTruthy();
  expect(screen.queryByText("Two things.")).toBeNull();
  expect(screen.getByText("Edited by you")).toBeTruthy();
  expect(screen.getAllByText("Left out by you")).toHaveLength(3);
  expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
});
