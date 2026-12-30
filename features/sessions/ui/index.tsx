// The sessions feature in the shell (D15): its rows in the sidebar's top area
// (search with its results, Needs you, the account warning), its groups and
// sessions in the sidebar's one tree (tree-part.ts), the
// `session` view (center or right pane), the `sessions.new` view (offered by
// the sidebar's New button), the default provider at the sidebar's foot, the Needs you deck (a modal
// over the panes, NeedsYou.tsx), its Settings pages (Providers, Notifications, Permissions, Compaction), and its keyboard commands and
// palette items (commands.ts).

import { sessionsContext } from "./context.ts";
import { defineFeatureUi, SETTINGS_GROUPS, useItem } from "@dev-hub/core/client";
import {
  BellIcon,
  CircleUserIcon,
  FoldVerticalIcon,
  PlugIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { PROVIDERS_SETTINGS, AccountWarning } from "./Account.tsx";
import { ProviderFoot, providersPalette } from "./ProviderFoot.tsx";
import { ProvidersSettings } from "./ProvidersPage.tsx";
import { composerKeyHints } from "./composer.ts";
import { externalStore } from "./external-data.ts";
import { ExternalView } from "./ExternalView.tsx";
import { sessionCommands, sessionsPalette } from "./commands.ts";
import {
  MCP_KEYWORDS,
  MCP_PART,
  MCP_SETTINGS,
  McpServersSettings,
  ProjectMcpServers,
} from "./McpServers.tsx";
import { NewSessionView } from "./NewSessionView.tsx";
import { COMPACTION_SETTINGS, CompactionSettings } from "./CompactionSettings.tsx";
import { PERMISSIONS_SETTINGS, PermissionsSettings } from "./PermissionsSettings.tsx";
import {
  NOTIFICATIONS_SETTINGS,
  NotificationsSettings,
  NotificationsWatcher,
} from "./Notifications.tsx";
import { ArchivedView } from "./ArchivedView.tsx";
import { projectNamesStore, sessionsStore } from "./data.ts";
import { NeedsYouDialog, QueueCount } from "./NeedsYou.tsx";
import { ProjectUnread } from "./ProjectUnread.tsx";
import { SearchRow } from "./SearchRow.tsx";
import { sessionModel } from "./SessionModel.tsx";
import { SessionView } from "./SessionView.tsx";
import { treeKeyHints } from "./tree-nav.ts";
import { sessionsTree } from "./tree-part.ts";
import { sessionsMentions } from "./mentions.tsx";
import { sessionRequests } from "./requests.tsx";

const sessionTitle = (title: string | undefined) => title ?? "Session";

export default defineFeatureUi({
  // Live mentions (docs/specs/mentions.md): sessions and their waiting requests in a chat.
  mentions: sessionsMentions,
  context: [sessionsContext],
  // Above the shell's New button (at 0): the search. Below it: what needs the user, and
  // last, only when something is wrong with the account, its warning.
  sidebarTop: [
    { id: "sessions.search", order: -10, Row: SearchRow },
    { id: "sessions.queue", order: 10, Row: QueueCount },
    { id: "sessions.account", order: 30, Row: AccountWarning },
  ],
  // Once there are two providers: which one new sessions start on, and the way to change it.
  sidebarFoot: [{ id: "sessions.defaultProvider", order: 10, Row: ProviderFoot }],
  sidebarTree: sessionsTree,
  // A project's unread sessions, counted on its row (T-56).
  badges: [{ on: "project", Badge: ProjectUnread }],
  // What waits in a session, for a view that shows it as part of something (a room's chat).
  requests: [sessionRequests],
  // What it runs on and the way to change that, for the same views (a room's composer and crew).
  controls: [sessionModel],
  settings: [
    {
      id: PROVIDERS_SETTINGS,
      title: "Providers",
      description:
        "The ways dev-hub runs claude (a binary, a config folder, flags, environment), who " +
        "each is signed in as and its usage limits, and the one new sessions start on.",
      group: SETTINGS_GROUPS.general,
      order: 10,
      icon: CircleUserIcon,
      keywords: [
        "account",
        "accounts",
        "sign in",
        "login",
        "plan",
        "subscription",
        "api key",
        "usage",
        "limits",
        "token",
        "wrapper",
        "config folder",
        "default",
      ],
      Page: ProvidersSettings,
    },
    {
      id: NOTIFICATIONS_SETTINGS,
      title: "Notifications",
      description: "When dev-hub tells you a session needs you. Kept in this browser.",
      group: SETTINGS_GROUPS.general,
      order: 20,
      icon: BellIcon,
      keywords: ["browser", "alerts", "bell"],
      Page: NotificationsSettings,
    },
    {
      id: PERMISSIONS_SETTINGS,
      title: "Permissions",
      description:
        "The permission mode new sessions start in, the lead's and rooms' included, and whether work a restart cut off resumes.",
      group: SETTINGS_GROUPS.general,
      order: 15,
      icon: ShieldCheckIcon,
      keywords: [
        "permission mode",
        "start mode",
        "auto",
        "plan",
        "default",
        "approve",
        "restart",
        "resume",
      ],
      Page: PermissionsSettings,
    },
    {
      id: COMPACTION_SETTINGS,
      title: "Compaction",
      description:
        "Compact agents' idle sessions before their prompt cache expires, so their next turn costs less.",
      group: SETTINGS_GROUPS.agents,
      order: 230,
      icon: FoldVerticalIcon,
      keywords: [
        "compact",
        "idle",
        "prompt cache",
        "cache",
        "context",
        "tokens",
        "usage",
        "summary",
      ],
      Page: CompactionSettings,
    },
    {
      id: MCP_SETTINGS,
      title: "MCP servers",
      description: "The MCP servers Claude Code sees for you, with their scope and status.",
      group: SETTINGS_GROUPS.agents,
      order: 220,
      icon: PlugIcon,
      keywords: MCP_KEYWORDS,
      Page: McpServersSettings,
    },
  ],
  projectSettings: [
    {
      id: MCP_PART,
      title: "MCP servers",
      group: "Agents",
      order: 40,
      icon: PlugIcon,
      Part: ProjectMcpServers,
    },
  ],
  views: [
    {
      kind: "session",
      title: (p) => sessionTitle(sessionsStore.getState().items.get(p.id ?? "")?.title),
      useTitle: (p) => sessionTitle(useItem(sessionsStore, p.id ?? "", (s) => s?.title)),
      View: SessionView,
    },
    {
      kind: "sessions.new",
      title: () => "New session",
      useTitle: (p) => {
        const name = useItem(projectNamesStore, p.projectId ?? "", (x) => x?.name);
        return name ? `New session in ${name}` : "New session";
      },
      View: NewSessionView,
    },
    {
      // A project's archived sessions (T-55), opened from its menu in the sidebar.
      kind: "sessions.archived",
      title: () => "Archived sessions",
      useTitle: (p) => {
        const name = useItem(projectNamesStore, p.projectId ?? "", (x) => x?.name);
        return name ? `Archived in ${name}` : "Archived sessions";
      },
      View: ArchivedView,
    },
    {
      // A Claude Code session started outside dev-hub, read-only (D4).
      kind: "sessions.external",
      title: (p) => externalStore.getState().items.get(p.claudeSessionId ?? "")?.title ?? "Session",
      useTitle: (p) =>
        useItem(externalStore, p.claudeSessionId ?? "", (s) => s?.title) ?? "Session",
      View: ExternalView,
    },
  ],
  commands: sessionCommands,
  palette: [sessionsPalette, providersPalette],
  keys: [...treeKeyHints, ...composerKeyHints],
  background: [NotificationsWatcher, NeedsYouDialog],
});
