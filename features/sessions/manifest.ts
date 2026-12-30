// Claude Code sessions in dev-hub's projects (board v0, layer 1). The host
// (host.ts) runs one Agent SDK query per live session; the verbs are its
// whole public surface. `createSessionsFeature` takes a fake `query` in tests.

import {
  forkSession,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  query,
} from "@anthropic-ai/claude-agent-sdk";
import { sessionContext } from "./context.ts";
import { defineFeature, type AgentToolsEvent, type DatabaseSync } from "@dev-hub/core";
import { PermissionMode } from "./chat.ts";
import { customisations } from "./customisations.ts";
import { createExternal, type SessionFiles } from "./external.ts";
import { createHost, type Host, type HostOf, type HostOptions } from "./host.ts";
import { searchMigrations } from "./search-index.ts";
import { migrations } from "./store.ts";
import { providerMigrations } from "./providers.ts";
import { folderSessionInfo } from "./transcript-branch.ts";
import { autoSwitchMigrations } from "./auto-switch.ts";
import { idleCompactionMigrations } from "./idle-compaction.ts";
import {
  mcpAdd,
  mcpReconnect,
  mcpRemove,
  mcpServers,
  mcpSetEnabled,
  mcpSignIn,
  mcpSignInCallback,
  mcpSignInCancel,
  mcpSignOut,
} from "./mcp/verbs.ts";
import { account } from "./verbs/account.ts";
import {
  addProvider,
  providers,
  removeProvider,
  setAutoSwitch,
  setDefaultProvider,
  setProvider,
  updateProvider,
} from "./verbs/providers.ts";
import { activity } from "./verbs/activity.ts";
import { answer } from "./verbs/answer.ts";
import { applied } from "./verbs/applied.ts";
import { archive, unarchive } from "./verbs/archive.ts";
import { attachment } from "./verbs/attachment.ts";
import { bind } from "./verbs/bind.ts";
import { brief, setBrief, setContact } from "./verbs/brief.ts";
import { tokenUse } from "./verbs/token-use.ts";
import { commands } from "./verbs/commands.ts";
import { configure } from "./verbs/configure.ts";
import { interrupt } from "./verbs/interrupt.ts";
import { groupVerbs } from "./verbs/groups.ts";
import { list } from "./verbs/list.ts";
import { makeup } from "./verbs/makeup.ts";
import { PROJECT_SESSIONS_ENTRY } from "./hub-tools.ts";
import { pending } from "./verbs/pending.ts";
import { remove } from "./verbs/remove.ts";
import { rename } from "./verbs/rename.ts";
import { idleCompaction, setIdleCompaction } from "./verbs/idle-compaction.ts";
import { restartResume, setRestartResume } from "./verbs/restart-resume.ts";
import { rebuildSearch, search } from "./verbs/search.ts";
import { send } from "./verbs/send.ts";
import { setPermissionMode } from "./verbs/permission-mode.ts";
import { setProfile, startWithProfile } from "./verbs/profile.ts";
import { start } from "./verbs/start.ts";
import { setPredecessor, setStartMode, startMode } from "./verbs/start-mode.ts";
import { stop } from "./verbs/stop.ts";
import { transcript } from "./verbs/transcript.ts";
import { markAllRead, markRead, markUnread, viewing } from "./verbs/unread.ts";
import { externalVerbs } from "./verbs/external.ts";

export function createSessionsFeature(
  options: Partial<HostOptions> & { files?: SessionFiles } = {},
) {
  // One host per hub, found by its database; created on start-up (or on the
  // first verb call in a test), when sessions left live are marked stopped.
  let hosts = new WeakMap<DatabaseSync, Host>();
  const running = new Set<Host>();
  const hostOf: HostOf = (ctx) => {
    let host = hosts.get(ctx.db);
    if (!host) {
      // New sessions start in the user's start mode (sessions.setStartMode,
      // "default" until they choose), never Claude Code's terminal default.
      // DEV_HUB_PERMISSION_MODE overrides it (e.g. "acceptEdits" for trial runs).
      // A session's own mode (sessions.setPermissionMode) wins from then on.
      const permissionMode = PermissionMode.safeParse(process.env.DEV_HUB_PERMISSION_MODE).data;
      // DEV_HUB_MODEL sets the model for new sessions (e.g. "haiku" for cheap
      // trial runs); unset, the user's own default applies.
      const model = process.env.DEV_HUB_MODEL || undefined;
      // The SDK reads only this process's config folder; a session on a provider with a
      // folder of its own is read there (LOCAL-74).
      const ownInfo = options.files?.getSessionInfo ?? getSessionInfo;
      const sessionInfo = (id: string, o: { dir: string; configDir: string | null }) =>
        o.configDir
          ? folderSessionInfo(o.configDir, id, { dir: o.dir })
          : ownInfo(id, { dir: o.dir });
      host = createHost(ctx, { query, permissionMode, model, sessionInfo, ...options });
      host.recover();
      hosts.set(ctx.db, host);
      running.add(host);
    }
    return host;
  };

  return defineFeature({
    name: "sessions",
    description:
      "Claude Code sessions run in a project's folder on the user's own `claude` login: start " +
      "one with a prompt, send more messages, follow the transcript live, answer permission " +
      "requests and questions, interrupt a turn, stop and resume sessions, and follow each " +
      "subagent as a subsession the user can write to as well. Messages can run /commands " +
      "and skills, mention @files and carry images; each session has its own model, effort " +
      "and permission mode (the mode is the user's to change). " +
      "Shows the Claude providers (ways to run `claude`: a binary, a config folder, flags and " +
      "environment, no credential), which one new sessions start on, each one's account and " +
      "usage limits, and which one each session runs on; only the user adds, changes or " +
      "removes one, or moves a session to another, and only the user sets auto-switch (moving a " +
      "session off a provider closing on a usage limit by itself, at its next turn). Lists the MCP servers Claude Code sees per project or user-wide with their status, and the user switches one on or off per project and reconnects one, signs in to or out of a remote one, and adds or removes one (sessions.mcpServers; the new server reaches new sessions). Shows each session's context window usage, and its tokens and estimated cost by kind (sessions.tokenUse), and, as the user sets it, compacts a dev-hub agent's idle session (a lead's, a room member's) before its prompt cache expires. Rename, delete (from dev-hub only) and search sessions, and sort them into the " +
      "user's sidebar groups. Sessions started outside dev-hub in a project's folder are " +
      "listed and readable, and continue in dev-hub as a copy (fork). The user can also run " +
      "a session that works only through dev-hub's verbs, kept to chosen projects (a profile). " +
      "Features may start a session as a role (an agent file's prompt and tools) with verbs " +
      "bound into its tools; both are the user's to grant.",
    summary: "Run, follow and answer Claude Code sessions in your projects.",
    requires: ["projects"],
    verbs: [
      ...[
        list,
        transcript,
        pending,
        start,
        send,
        stop,
        answer,
        configure,
        setPermissionMode,
        startMode,
        setStartMode,
        restartResume,
        setRestartResume,
        idleCompaction,
        setIdleCompaction,
        setPredecessor,
        interrupt,
        commands,
        applied,
        attachment,
        account,
        providers,
        addProvider,
        updateProvider,
        setDefaultProvider,
        removeProvider,
        setProvider,
        setAutoSwitch,
        mcpServers,
        mcpSetEnabled,
        mcpReconnect,
        mcpSignIn,
        mcpSignInCallback,
        mcpSignInCancel,
        mcpSignOut,
        mcpAdd,
        mcpRemove,
        startWithProfile,
        setProfile,
        bind,
        setBrief,
        setContact,
        brief,
        tokenUse,
        makeup,
        archive,
        unarchive,
        markRead,
        markUnread,
        markAllRead,
        viewing,
      ].map((make) => make(hostOf)),
      // Housekeeping: titles, deleting, search and sidebar groups.
      rename,
      activity,
      remove(hostOf),
      search,
      rebuildSearch,
      ...groupVerbs,
      // Sessions started outside dev-hub (D4): listed, read and continued as a fork.
      ...externalVerbs(
        createExternal(
          options.files ?? { listSessions, getSessionInfo, getSessionMessages, forkSession },
          hostOf,
        ),
      ),
    ],
    migrations: [
      ...migrations,
      ...searchMigrations,
      ...providerMigrations,
      ...autoSwitchMigrations,
      ...idleCompactionMigrations,
    ],
    // What a project may set: Claude Code's written progress summaries for subagents.
    customisations,
    // Project sessions' tool switches, in Settings → Agents (docs/specs/session-tools.md).
    agents: async () => [PROJECT_SESSIONS_ENTRY],
    // A session the person attaches to a chat message (context-picker.md).
    context: [sessionContext(hostOf)],
    // The account is read on the first sessions.account call (the sidebar
    // makes it when the page opens), so tests that boot the hub start no `claude`.
    // Then, a little later, the sessions the last shutdown cut off resume (with the user's
    // switch on; docs/specs/restart-resume.md).
    start: (ctx) => hostOf(ctx).scheduleResume(),
    // The user switched an agent's tools, or a feature on or off: the live sessions
    // whose tools that changes get theirs rebuilt between turns.
    on: {
      "hub.agentToolsChanged": (event, ctx) =>
        hostOf(ctx).agentToolsChanged((event as AgentToolsEvent).agent.agent),
      "hub.features": (_event, ctx) => hostOf(ctx).featuresChanged(),
    },
    // A running turn may finish first (see `stopWait`); sessions waiting
    // for the user stop at once and resume on the next start. Until then the
    // host stays reachable: the user can still interrupt, stop or answer.
    stop: async (reason) => {
      const wait = stopWait(reason);
      const onWait = (titles: string[]) =>
        console.log(
          `dev-hub: waiting for ${titles.length} running turn(s) to finish` +
            (reason === "shutdown" ? " (Ctrl+C again stops now): " : " (sessions switched off): ") +
            titles.map((t) => `"${t}"`).join(", "),
        );
      const stopping = [...running];
      try {
        await Promise.all(
          stopping.map((host) =>
            host.stopAll({ drain: wait?.signal, onWait, mark: reason === "shutdown" }),
          ),
        );
      } finally {
        wait?.dispose();
        // Forgotten, so switching sessions on again starts a fresh host.
        hosts = new WeakMap();
        running.clear();
      }
    },
  });
}

/** How long a switch-off lets running turns finish, whatever the mode: a setting never loses a turn. */
const SWITCH_WAIT_MS = 10 * 60_000;

/**
 * How long stopping lets running turns finish. At shutdown that is
 * DEV_HUB_SHUTDOWN_WAIT_MS (the daily instance sets it; unset or 0 stops at
 * once, as `pnpm dev` and tests do), and a further SIGINT or SIGTERM during
 * the wait (a second Ctrl+C) ends it. A switch in Settings always waits (up
 * to SWITCH_WAIT_MS); the user can interrupt the turns meanwhile, and
 * Ctrl+C hands over to shutdown.
 */
function stopWait(reason: "shutdown" | "switch") {
  const ms =
    reason === "switch" ? SWITCH_WAIT_MS : Number(process.env.DEV_HUB_SHUTDOWN_WAIT_MS ?? 0);
  if (!(ms > 0)) return undefined;
  const now = new AbortController();
  const stopNow = () => now.abort();
  // A signal ends the wait either way: on shutdown it is the second Ctrl+C;
  // during a switch, shutdown takes over (and drains by its own rule).
  process.on("SIGINT", stopNow);
  process.on("SIGTERM", stopNow);
  return {
    signal: AbortSignal.any([now.signal, AbortSignal.timeout(ms)]),
    dispose() {
      process.off("SIGINT", stopNow);
      process.off("SIGTERM", stopNow);
    },
  };
}

export default createSessionsFeature();
