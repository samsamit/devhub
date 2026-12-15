// What triggers shares with the board, checked where both may be imported: the
// composition root. A ticket's `sessions` and `unread` subjects are built by
// triggers with the rule the tickets UI uses for its summaries; this test runs
// both over every combination of a few sessions, a subsession and a room, and
// they must agree (docs/specs/triggers.md 2).

import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyState, fromItems, type ItemState } from "@dev-hub/core/client";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { Ticket } from "../features/tickets/contract.ts";
import {
  deriveSummaries,
  type RoomLite as BoardRoom,
  type SessionLite as BoardSession,
  type SessionStatus,
} from "../features/tickets/ui/apply.ts";
import { sessionsValue, unreadValue } from "../features/tickets/ui/views.ts";
import { sessionsOf } from "../features/triggers/facts.ts";
import { boot } from "../features/triggers/harness.ts";
import workspaces from "../features/workspaces/manifest.ts";

const STATUSES: SessionStatus[] = ["starting", "running", "waiting", "idle", "stopped", "error"];
const ticket = (extra: Partial<Ticket>): Ticket =>
  ({
    id: "a",
    projectId: "p1",
    number: 1,
    key: "T-1",
    title: "a",
    state: "todo",
    category: "open",
    sessionIds: [],
    roomIds: [],
    fields: {},
    commentCount: 0,
    ...extra,
  }) as Ticket;

describe("a ticket's sessions subject", () => {
  it("agrees with the board's summary for every mix of statuses, a subsession, unread and a room", () => {
    let checked = 0;
    for (const direct of [undefined, ...STATUSES]) {
      for (const sub of [undefined, ...STATUSES]) {
        for (const member of [undefined, ...STATUSES]) {
          for (const room of ["none", "open", "proposed"] as const) {
            for (const unread of [false, true]) {
              const mk = (id: string, status: SessionStatus, parentId: string | null = null) => ({
                id,
                projectId: "p1",
                parentId,
                title: id,
                status,
                ...(unread ? { unread: true } : {}),
              });
              const all = [
                ...(direct ? [mk("d", direct)] : []),
                ...(direct && sub ? [mk("sub", sub, "d")] : []),
                ...(member ? [mk("m", member)] : []),
              ];
              const roomIds = room === "none" ? [] : ["r1"];
              const t = ticket({ sessionIds: direct ? ["d"] : [], roomIds });
              const boardRoom: BoardRoom[] =
                room === "none"
                  ? []
                  : [
                      {
                        id: "r1",
                        projectId: "p1",
                        title: "R",
                        status: room,
                        sessionIds: member ? ["m"] : [],
                      },
                    ];
              const summary = deriveSummaries(
                emptyState as ItemState<never>,
                fromItems([t], (x) => x.id),
                fromItems(all as BoardSession[], (s) => s.id),
                fromItems(boardRoom, (r) => r.id),
              ).items.get("a");
              const mine = sessionsOf(
                t,
                all.map((s) => ({ ...s, role: null, mode: "default" })),
                boardRoom.map((r) => ({
                  id: r.id,
                  status: r.status,
                  members: r.sessionIds.map((sessionId) => ({ sessionId })),
                })),
              );
              expect(mine, JSON.stringify({ direct, sub, member, room, unread })).toEqual({
                sessions: sessionsValue(summary),
                unread: unreadValue(summary),
              });
              checked += 1;
            }
          }
        }
      }
    }
    expect(checked).toBe(7 * 7 * 7 * 3 * 2);
  });
});

// Real git, several processes: slow when the whole suite runs.
describe("a workspace trigger against the real workspaces feature", { timeout: 30_000 }, () => {
  const tmps: string[] = [];
  afterEach(() => {
    for (const dir of tmps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const sh = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  it("removes a merged worktree and refuses an unmerged, a detached and a busy one", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "dh-trig-ws-")));
    tmps.push(root);
    sh(root, "init", "-q", "-b", "main");
    sh(root, "config", "user.email", "t@example.com");
    sh(root, "config", "user.name", "T");
    writeFileSync(join(root, ".gitignore"), ".claude/worktrees/\n");
    writeFileSync(join(root, "README.md"), "hi\n");
    sh(root, "add", ".");
    sh(root, "commit", "-q", "-m", "first");
    const h = await boot({ extra: [workspaces] });
    h.w.projects[0]!.path = root;
    await h.call("workspaces.setSetting", {
      projectId: "p1",
      kind: "worktree",
      worktree: { where: ".claude/worktrees/{key}", branch: "{key}-x", base: null, setup: null },
    });
    const made = async () => {
      const t = h.ticket({ category: "done", state: "done" });
      const { workspace } = await h.call("workspaces.ensure", { projectId: "p1", ticketId: t.id });
      return workspace;
    };
    const commit = (cwd: string, file: string) => {
      writeFileSync(join(cwd, file), file);
      sh(cwd, "add", ".");
      sh(cwd, "commit", "-q", "-m", file);
    };
    const merged = await made();
    commit(merged.path, "a.txt");
    sh(root, "merge", "-q", "--ff-only", merged.branch);
    const unmerged = await made();
    commit(unmerged.path, "b.txt");
    const detached = await made();
    sh(detached.path, "checkout", "-q", "--detach");
    commit(detached.path, "c.txt");
    const busy = await made();
    h.w.sessions.push({
      id: "s1",
      projectId: "p1",
      parentId: null,
      title: "Working",
      status: "running",
      directory: busy.path,
      live: true,
    });
    const t = await h.running({
      kind: "workspace",
      name: "Clean up",
      conditions: [{ on: "ticket.category", is: "done" }],
      heldForMin: 0,
      actions: [{ type: "removeWorkspace" }],
    });
    await h.settle();
    const by = Object.fromEntries(
      (await h.runs(t)).map((r: any) => [r.itemId, [r.actions[0].outcome, r.actions[0].note]]),
    );
    expect(by[merged.id][0]).toBe("done");
    expect(by[unmerged.id]).toEqual(["skipped", expect.stringMatching(/isn't merged/)]);
    expect(by[busy.id]).toEqual(["skipped", expect.stringMatching(/Working.*runs in it/)]);
    // The detached one has no commits of its own on its branch, so only the lock can tell.
    expect(by[detached.id]).toEqual([
      "failed",
      expect.stringMatching(/detached with 1 commit no branch has/),
    ]);
    const list = await h.call("workspaces.list", { projectId: "p1" });
    expect(
      list.workspaces.map((x: any) => x.id).toSorted((a: string, b: string) => a.localeCompare(b)),
    ).toEqual([unmerged.id, detached.id, busy.id].toSorted((a, b) => a.localeCompare(b)));
  });
});
