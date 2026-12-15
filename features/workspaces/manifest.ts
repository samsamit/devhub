// Workspaces (docs/specs/workspaces.md): each project says how a ticket gets
// its own place to work (none, a git worktree, or the person's own command),
// and tickets.start and rooms (as a member starts) start the ticket's sessions inside it.
// Off by default.

import { defineFeature, type VerbContext } from "@dev-hub/core";
import type { Workspace } from "./contract.ts";
import { clearOne, contributions, provideAll, provideOne } from "./fields.ts";
import { migrations } from "./store.ts";
import { storeOf } from "./workspaces.ts";
import { checkout, checkouts, holdCheckout, removeCheckout } from "./verbs/checkouts.ts";
import { setSetting, setting } from "./verbs/setting.ts";
import {
  asks,
  diff,
  ensure,
  get,
  keep,
  list,
  openInEditor,
  remove,
  removeAnyway,
  reveal,
} from "./verbs/workspaces.ts";

export default defineFeature({
  name: "workspaces",
  description:
    "Gives each ticket its own place to work, by the project's workspace setting " +
    "(workspaces.setting; only the person sets it, with workspaces.setSetting): none (sessions " +
    "run in the project folder), worktree (a git worktree per ticket, by default at " +
    ".claude/worktrees/<key> on branch <key>-<slug> from the repo's main branch, with an " +
    "optional setup command run once inside), or custom (the person's own command creates, " +
    "checks and removes one, like a custom command's folders). tickets.start and a room linked to a " +
    "ticket when it is OKed make or reuse the ticket's workspace (workspaces.ensure) and " +
    "start their sessions inside it; a later session on the ticket reuses it. A workspace " +
    "is always inside the project folder, and a session there keeps its project. While it " +
    "runs every ticket has two read-only fields: workspaces.path (its folder) and " +
    "workspaces.branch. workspaces.list says each one's status, uncommitted changes, whether " +
    "its branch is merged and whether it is ready to remove; removing (workspaces.remove) is " +
    "the person's call, refused with uncommitted changes (with ask: true it puts the removal to " +
    "the person in Needs you instead, read with workspaces.asks and workspaces.diff; only their " +
    "click, Remove anyway or Keep, answers it); opening one in their editor " +
    "(workspaces.openInEditor) or file browser (workspaces.reveal) is theirs too. Apart from those, workspaces.checkout " +
    "puts a commit's files in a folder of their own for reading (a pull request under review, " +
    "pulls.startSession): on no branch, without Claude's own files, no session's folder to run " +
    "in; workspaces.checkouts lists them and workspaces.removeCheckout is the person's.",
  summary: "Each ticket gets its own git worktree or workspace, and its sessions run there.",
  requires: ["projects", "tickets"],
  verbs: [
    setting,
    setSetting,
    ensure,
    get,
    list,
    remove,
    openInEditor,
    reveal,
    asks,
    diff,
    removeAnyway,
    keep,
    checkout,
    holdCheckout,
    checkouts,
    removeCheckout,
  ],
  migrations,
  contributes: contributions,
  start: (ctx) => {
    void provideAll(ctx);
  },
  on: {
    "workspaces.upserted": (event, ctx: VerbContext) =>
      provideOne(ctx, event.workspace as Workspace),
    "workspaces.removed": (event, ctx: VerbContext) =>
      clearOne(ctx, String(event.projectId), String(event.ticketId)),
    // A removed project's asks go with it; the browser drops the open ones.
    "projects.removed": (event, ctx: VerbContext) => {
      const projectId = String(event.id);
      for (const workspaceId of storeOf(ctx).dropProjectAsks(projectId)) {
        ctx.emit({ type: "workspaces.askGone", projectId, workspaceId, how: "withdrawn" });
      }
    },
    "sessions.removed": (event, ctx: VerbContext) => storeOf(ctx).dropHolder(String(event.id)),
  },
});
