// How a feature's UI appears in the three-pane shell (D8, D15). A feature's
// `ui/index.tsx` default-exports `defineFeatureUi({...})`; the shell finds the
// enabled features' UIs. Core never names a feature.
//
// Layout: a resizable left panel (sidebar sections from features), a center
// pane and a resizable right pane. Each pane shows one view at a time; views
// can be opened in either pane and moved between them.

import type { ProposalEditor } from "./proposal-editors.ts";
import type { NeedsYouKind } from "./needs-you.ts";
import type { ItemControl } from "./controls.ts";
import type { ItemRequests } from "./requests.ts";
import type { ComponentType, ReactNode } from "react";
import type { RowAction } from "../ui/custom/RowMenus.tsx";
import type { ContextKind } from "./context.ts";
import type { MentionKind } from "./mentions.ts";
import type { TreeSource } from "./tree.ts";

export type PaneId = "center" | "right";

/** Which view to show: its kind plus string params, e.g. { kind: "session", params: { id } }. */
export type ViewRef = { kind: string; params: Record<string, string> };

export type FeatureView = {
  /** Unique across features, usually `<feature>` or `<feature>.<thing>`. */
  kind: string;
  /** Title for the pane header; may read the params. */
  title: (params: Record<string, string>) => string;
  /**
   * Optional hook for a live title, e.g. read from the item the view shows;
   * the pane header uses it instead of `title` when given.
   */
  useTitle?: (params: Record<string, string>) => string;
  /**
   * Which params make it another view: while this stays the same, the view stays mounted and gets
   * the new params (a file chosen in a tree). All of them when not given. The pane's history and
   * its scroll memory go by every param either way.
   */
  key?: (params: Record<string, string>) => string;
  /** The view's content. `pane` says where it is shown. */
  View: ComponentType<{ params: Record<string, string>; pane: PaneId }>;
};

export type SidebarSection = {
  id: string;
  title: string;
  /** Lower comes first. */
  order?: number;
  /**
   * A section that can grow long (e.g. a list of sessions): it takes the
   * left panel's spare height and scrolls on its own, so the sections after
   * it keep their headers in view. The panel scrolls as a whole only when
   * even that doesn't fit. Fill sections split that height by `weight`
   * (default 1); one with less content than its share takes only that.
   */
  fill?: boolean | { weight: number };
  Section: ComponentType;
};

/**
 * A row in the sidebar's top area, above the sections and without a header:
 * one thing reached all day (a search field, what needs the user, a chat). The
 * shell draws the rows in order with its own New button among them at 0: a
 * negative `order` goes above the button, any other below. A row that has
 * nothing to say (a warning while all is well) renders nothing.
 */
export type SidebarTopRow = {
  /** Unique across features, usually `<feature>.<thing>`. */
  id: string;
  /** Lower comes first; the shell's New button sits at 0. */
  order?: number;
  Row: ComponentType;
};

/** What a command sees when it runs: the pane the user last worked in and what it shows. */
export type CommandContext = {
  /** The active pane: the one focus was last in (center when none yet). */
  pane: PaneId;
  /** The view the active pane shows. */
  view: ViewRef | null;
  /** What each pane shows. */
  views: { center: ViewRef | null; right: ViewRef | null };
};

/**
 * Something the user can do from the command palette and, with `shortcut`,
 * from the keyboard anywhere in the app. The shell owns the palette and the
 * key handler; features only list their commands.
 */
export type FeatureCommand = {
  /** Unique across features, usually `<feature>.<action>`. */
  id: string;
  title: string;
  /** The palette and the shortcuts overlay group commands by this, e.g. "Sessions". */
  group: string;
  /** Lower comes first in the palette, like a sidebar section's `order`; the shell's come last. */
  order?: number;
  /** More words the palette matches, e.g. "create start chat". */
  keywords?: string[];
  /**
   * A chord or a sequence of chords (core/client/keys.ts): "mod+shift+o",
   * "?", "g s". Sequences and chords without Ctrl/⌘ don't fire while the user
   * types in a field.
   */
  shortcut?: string;
  /** More shortcuts that run it, shown in the shortcuts overlay only. */
  also?: string[];
  /** The browser acts on these keys too: the shell takes them even when the command doesn't apply. */
  keepsKeys?: boolean;
  /** Whether the command applies now; hidden from the palette and its shortcut idle otherwise. */
  when?: (ctx: CommandContext) => boolean;
  /**
   * The command makes a new thing of the feature's (a session, a ticket): the
   * sidebar's New button offers it too, as `label` (the thing: "Session")
   * with the command's shortcut beside it. With one such command running, the
   * button runs it directly under the command's `title`.
   */
  create?: {
    label: string;
    /** A 16px icon before the label (a lucide icon). */
    icon?: ComponentType<{ className?: string }>;
    /** Lower comes first in the New menu. */
    order?: number;
  };
  run: (ctx: CommandContext) => void;
};

/** One thing the palette can open, e.g. a session. Enter opens it in the center, mod+Enter on the right. */
export type PaletteItem = {
  id: string;
  title: string;
  /** Shown muted beside the title and matched too, e.g. the project. */
  detail?: string;
  keywords?: string[];
  open: (pane: PaneId) => void;
};

/** A palette group of items a feature can open, read live while the palette is open. */
export type PaletteSource = {
  id: string;
  group: string;
  /** A hook: the items to search, in their default order. */
  useItems: () => PaletteItem[];
};

/** A key handled inside a feature's own UI (e.g. arrows in a tree), listed in the shortcuts overlay. */
export type KeyHint = { group: string; title: string; shortcut: string };

/**
 * A badge on one item, e.g. a ticket's key on a session; it renders nothing
 * for an item it doesn't mark. Two rules:
 * - `passive`: the outlet sits inside a control (a tree row), so the badge
 *   renders no interactive element (no button, link, input or tabindex).
 * - Not passive: it may be a control, whose accessible label says what it
 *   opens (e.g. "Open ticket T-12").
 * (Not `inert`: that is an HTML attribute, and a badge spreading its props
 * onto an element would drop itself from the accessibility tree.)
 */
export type BadgeComponent = ComponentType<{ id: string; passive: boolean }>;

/** A badge a feature adds to items of kind `on` (the view refs' kind, e.g. "session"), whoever owns them. */
export type ItemBadge = { on: string; Badge: BadgeComponent };

/**
 * Menu entries a feature adds to another feature's items of kind `on` (e.g.
 * "session"), whoever owns them: the owner's row menus and page header menus
 * draw them after their own, a separator between features. `actions` is
 * called each time a menu opens; an empty list adds nothing.
 */
export type ItemActions = {
  on: string;
  /** Lower comes first. */
  order?: number;
  /**
   * `item` is the owner's own record of it when the owner has one (e.g. a
   * session's summary), so an entry needn't wait for its own copy to load.
   */
  actions: (id: string, item?: unknown) => RowAction[];
};

/**
 * A tab a feature adds to another feature's view of items of kind `on`
 * (docs/specs/ticket-page.md 3), whoever owns the view. The view draws the
 * tabs `useTabs(on)` gives after its own, by `order`.
 */
export type ItemTab = {
  /** The item kind, e.g. "ticket". */
  on: string;
  /** `<feature>.<name>`, unique among the view's tabs. */
  id: string;
  label: string;
  /** Lower first; the owning view's own tabs say which numbers they take. */
  order?: number;
  /** Drawn after the label inside the tab (a count or a state dot); passive. */
  Mark?: BadgeComponent;
  /**
   * The tab's content. It scrolls in the view's one scroller: no height and
   * no vertical overflow of its own.
   */
  Panel: ComponentType<{ id: string; pane: PaneId }>;
  /** A hook: whether the tab shows for this item now; always when left out. */
  useShown?: (id: string) => boolean;
};

/** One call of a verb in a session's chat, as its tool view gets it. */
export type ToolViewProps = {
  /** The tool's input as the agent sent it. */
  input: Record<string, unknown>;
  /** The verb's output as text (JSON) once it answered; null while running. */
  result: string | null;
  status: "running" | "done" | "error";
};

/**
 * A view shown in a chat under a tool call of this feature's verb (e.g. a card
 * with the item it made and its actions); the call's own line stays above it.
 */
export type ToolView = { verb: string; View: ComponentType<ToolViewProps> };

/** What a settings page or part is given. */
export type SettingsPageProps = {
  /**
   * What `openSettings(page, item)` named, in the page's own terms (e.g. one
   * schedule's id, or "new"); undefined when the page opens from the
   * navigation. A page moves within itself by calling `openSettings` again.
   */
  item?: string;
};

/**
 * A page in the shell's Settings, for managing the feature's own things (its
 * lists, its switches). The shell draws the navigation entry, the title and
 * the description, and scrolls the page; `Page` is only the content, with its
 * own loading, empty and error states. A page shows while its feature runs.
 * Not for customisations (P8): core's one generic form edits those, opened
 * with `openCustomisation`.
 *
 * An entry gives `Page` or `view`, one of the two. `view` is for a working
 * view of the feature's with its own navigation and editors, too large for
 * the floating page: the navigation lists it like a page, and choosing it (or
 * `openSettings(id)`) closes Settings and opens that view in the center.
 */
export type SettingsPage = {
  /** Unique across features, usually `<feature>`; `hub.` ids are the shell's own. */
  id: string;
  /** The navigation entry and the page's heading, e.g. "Schedules". */
  title: string;
  /** One line under the heading: what the page holds and when a change applies. */
  description: string;
  /** The navigation group's label (`SETTINGS_GROUPS` has the usual ones). */
  group: string;
  /** Lower comes first; a group sits where its first page does. The shell's own: 0, 100, 200. */
  order?: number;
  /** A 16px icon before the title in the navigation (a lucide icon). */
  icon?: ComponentType<{ className?: string }>;
  /** More words the palette's "Settings: <title>" command matches. */
  keywords?: string[];
} & (
  | {
      /** The page's content. */
      Page: ComponentType<SettingsPageProps>;
      view?: undefined;
    }
  | {
      /**
       * Instead of `Page`: the view this entry opens in the center, closing
       * Settings. Its `description` is the entry's tooltip and what a screen
       * reader adds to its name, so it says that a view opens.
       */
      view: ViewRef;
      Page?: undefined;
    }
);

/**
 * A part a feature draws inside one of the shell's own settings pages, above
 * the shell's content there: the project list on `SETTINGS_PROJECTS`.
 */
export type SettingsPart = {
  /** The shell page's id, e.g. `SETTINGS_PROJECTS`. */
  page: string;
  /** Unique across features, usually `<feature>.<thing>`. */
  id: string;
  /** Lower comes first among the page's parts. */
  order?: number;
  Part: ComponentType<SettingsPageProps>;
};

/** What a project settings part is given. */
export type ProjectSettingsPartProps = {
  /** The project whose settings show (its id). */
  project: string;
};

/**
 * A part of one project's settings (Settings, Project settings), for
 * per-project settings that are not a customisation (those are parts on
 * their own: core's generic form edits each). The page lists the parts in
 * its own navigation, grouped, and draws the part's title above `Part`;
 * `Part` is only the content, with its own loading, empty and error states.
 * Open one with `openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(project, id))`.
 */
export type ProjectSettingsPart = {
  /** Unique across features, usually `<feature>.<thing>`. */
  id: string;
  /** Its entry in the page's navigation and its heading, e.g. "Linear". */
  title: string;
  /** The navigation group's label; the feature's name (title case) when not given. */
  group?: string;
  /** Lower comes first within its group; a group sits where its first part does. */
  order?: number;
  /** A 16px icon before the title (a lucide icon). */
  icon?: ComponentType<{ className?: string }>;
  Part: ComponentType<ProjectSettingsPartProps>;
};

/** What a customisation's preview is given: the draft being edited, unsaved. */
export type CustomisationPreviewProps = {
  project: string;
  document: Record<string, unknown>;
  /**
   * With a `tree` field in the form (the first one, if there are several):
   * the path (indexes, `[1, 0]` the first child of the second node) of the
   * node picked in its outline, which the preview may outline; and
   * `onSelect` to pick one from the preview (null: none).
   */
  selected?: readonly number[] | null;
  onSelect?: (path: readonly number[] | null) => void;
};

/**
 * A live preview beside core's generic form for one of the feature's own
 * customisations (`name` as registered in its manifest): it draws the draft
 * document as the feature's views would. It edits and saves nothing (P8).
 */
export type CustomisationPreview = {
  name: string;
  Preview: ComponentType<CustomisationPreviewProps>;
};

/** What a tree row is given (see `SidebarTreePart`). */
export type TreeRowProps = {
  /** The item's id (the node's key without its kind). */
  id: string;
  /** How many children the tree has for it. */
  count: number;
  /**
   * Its children's rows, already laid out (a list), or null when it has
   * none: the row puts them where they go, usually inside its own collapsible.
   */
  children: ReactNode;
};

/**
 * What a feature adds to the sidebar's one tree (docs/specs/sidebar-tree.md):
 * project → its tickets → their rooms and sessions, and what has no ticket
 * under the project. Core merges every running feature's parts.
 */
export type SidebarTreePart = {
  /** Where its nodes come from, and the other features' nodes it claims (core/client/tree.ts). */
  sources?: TreeSource[];
  /**
   * The row of each kind of node the feature owns. A root's row is the
   * shell's (its label, its kind's `badges` and the `rootActions`).
   */
  rows?: { kind: string; Row: ComponentType<TreeRowProps> }[];
  /** Entries for a root's menu, e.g. "New session…" in a project. */
  rootActions?: {
    /** The root kind they go on, e.g. "project". */
    on: string;
    /** Lower comes first; separators come between features. */
    order?: number;
    actions: (id: string) => RowAction[];
  }[];
  /** Wraps the whole tree, for what spans rows (drag and drop, a confirmation dialog). */
  Wrap?: ComponentType<{ children: ReactNode }>;
};

export type FeatureUi = {
  /** Rows in the sidebar's top area, above the sections (see `SidebarTopRow`). */
  sidebarTop?: SidebarTopRow[];
  /**
   * Quiet rows pinned at the sidebar's foot, under the sections, in `order`:
   * a standing fact worth a glance (e.g. which account new turns use). A row with
   * nothing to say renders nothing; warnings belong in the top area.
   */
  sidebarFoot?: SidebarTopRow[];
  sidebar?: SidebarSection[];
  /** Nodes, rows and menu entries in the sidebar's one tree, under the top area. */
  sidebarTree?: SidebarTreePart;
  /**
   * The view the center shows when it opens empty, saved layout or not. The
   * first enabled feature that names one wins.
   */
  startView?: ViewRef;
  views?: FeatureView[];
  commands?: FeatureCommand[];
  palette?: PaletteSource[];
  keys?: KeyHint[];
  /**
   * Components the shell renders once, invisibly, for the page's lifetime,
   * whatever the layout shows: work that must not wait for a sidebar or a
   * view to mount (e.g. watching sessions for notifications). They render
   * nothing visible.
   */
  background?: ComponentType[];
  /** Badges on other features' items; their outlets read them with `useBadges(on)`. */
  badges?: ItemBadge[];
  /**
   * How the feature shows what waits for the person on its own items, for
   * other features' views of them; those read it with `useItemRequests(on)`.
   */
  requests?: ItemRequests[];
  /**
   * A compact control for the feature's own items (a session's model and
   * effort), for other features' views of them; those draw it with `useItemControl(on)`.
   */
  controls?: ItemControl[];
  /** Menu entries on other features' items; their menus read them with `useItemActions(on)`. */
  itemActions?: ItemActions[];
  /** Tabs on other features' views of items; those views read them with `useTabs(on)`. */
  tabs?: ItemTab[];
  /**
   * Kinds of live mention the feature knows (docs/specs/mentions.md): chats
   * render a `devhub:<kind>/` link, or text a kind's `find` recognises, as its chip.
   */
  mentions?: MentionKind[];
  /**
   * Kinds of item the person can attach to a chat message as context
   * (docs/specs/context-picker.md); the feature's manifest reads them (`context`).
   */
  context?: ContextKind[];
  /** Views under tool calls of this feature's verbs in a chat; read with `useToolViews`. */
  toolViews?: ToolView[];
  /**
   * The editors a setting proposal's Edit opens for this feature's proposable
   * verbs, prefilled with the proposed input (proposal-editors.ts).
   */
  proposalEditors?: ProposalEditor[];
  /**
   * Kinds of item that wait only for the person (a room proposal, a candidate),
   * shown as cards in Needs you beside the sessions' requests (needs-you.ts).
   */
  needsYou?: NeedsYouKind[];
  /** Pages in the shell's Settings; open one with `openSettings(id, item?)`. */
  settings?: SettingsPage[];
  /** Parts of the shell's own settings pages. */
  settingsParts?: SettingsPart[];
  /** Parts of each project's settings page, beside the customisations core lists there. */
  projectSettings?: ProjectSettingsPart[];
  /** Live previews for the feature's customisations in core's generic form. */
  customisationPreviews?: CustomisationPreview[];
};

export function defineFeatureUi(ui: FeatureUi): FeatureUi {
  return ui;
}

// The shell's layout API lives in `./layout.ts` and is exported from
// `@dev-hub/core/client`:
//   openView(ref: ViewRef, pane: PaneId = "center"): void   // replaces what the pane shows
//   moveView(from: PaneId, to: PaneId): void                // swaps when `to` is occupied
//   closeView(pane: PaneId): void
//   useLayout(): { center: ViewRef | null; right: ViewRef | null }
