// Collects the enabled features' UIs (D8, D15). The shell globs
// `features/*/ui/index.tsx` and hands the default exports here, keyed by
// path; only features in the enabled list count. Core never names a feature.

import type { ProposalEditor } from "./proposal-editors.ts";
import type { NeedsYouKind } from "./needs-you.ts";
import type { ItemControl } from "./controls.ts";
import type { ItemRequests } from "./requests.ts";
import type { ComponentType, ReactNode } from "react";
import { collectCommands } from "./commands.ts";
import type {
  BadgeComponent,
  CustomisationPreviewProps,
  ItemActions,
  ItemTab,
  ProjectSettingsPart,
  FeatureCommand,
  FeatureUi,
  FeatureView,
  KeyHint,
  PaletteSource,
  SettingsPage,
  SettingsPart,
  SidebarSection,
  SidebarTopRow,
  SidebarTreePart,
  ToolViewProps,
  TreeRowProps,
  ViewRef,
} from "./feature-ui.ts";
import type { ContextKind } from "./context.ts";
import type { MentionKind } from "./mentions.ts";
import type { TreeSource } from "./tree.ts";

/** The running features' tree parts, merged. */
export type ShellTree = {
  sources: TreeSource[];
  /** Row by node kind; the first feature to name a kind wins. */
  rows: ReadonlyMap<string, ComponentType<TreeRowProps>>;
  rootActions: NonNullable<SidebarTreePart["rootActions"]>;
  wraps: ComponentType<{ children: ReactNode }>[];
};

export type ShellUi = {
  /** Every enabled feature's rows for the sidebar's top area, by `order` (then the enabled list's order). */
  sidebarTop: SidebarTopRow[];
  /** Every enabled feature's rows for the sidebar's foot, by `order`. */
  sidebarFoot: SidebarTopRow[];
  /** Every enabled feature's sidebar sections, by `order` (then the enabled list's order). */
  sidebar: SidebarSection[];
  /** The sidebar's one tree: every enabled feature's sources, rows, root menu entries and wraps. */
  tree: ShellTree;
  /** Views by kind. */
  views: ReadonlyMap<string, FeatureView>;
  /** Every enabled feature's commands, in the enabled list's order (ids and shortcuts unique). */
  commands: FeatureCommand[];
  /** What the palette can open, by feature. */
  palette: PaletteSource[];
  /** Keys handled inside features' own UI, for the shortcuts overlay. */
  keys: KeyHint[];
  /** Components the shell renders once, invisibly, whatever the layout shows. */
  background: ComponentType[];
  /** The center's view when it opens empty: the first enabled feature's `startView`. */
  startView?: ViewRef;
  /** Badges by the item kind they go on, in the enabled list's order. */
  badges: ReadonlyMap<string, readonly BadgeComponent[]>;
  /** What waits on items, by their kind; the first feature naming a kind wins. */
  requests: ReadonlyMap<string, ItemRequests>;
  /** Controls for items, by their kind; the first feature naming a kind wins. */
  controls: ReadonlyMap<string, ItemControl>;
  /** Menu entries by the item kind they go on, by `order` (then the enabled list's order). */
  itemActions: ReadonlyMap<string, readonly ItemActions[]>;
  /** Tabs by the item kind they go on, by `order` (then the enabled list's order); ids unique per kind. */
  tabs: ReadonlyMap<string, readonly ItemTab[]>;
  /** The running features' tool views, by verb name; the first feature naming a verb wins. */
  toolViews: ReadonlyMap<string, ComponentType<ToolViewProps>>;
  /** The running features' proposal editors, by verb name; the first feature naming a verb wins. */
  proposalEditors: ReadonlyMap<string, ProposalEditor["open"]>;
  /** The running features' Needs you kinds, in the enabled list's order. */
  needsYou: NeedsYouKind[];
  /** The running features' mention kinds, in the enabled list's order; the first to name a kind wins. */
  mentions: MentionKind[];
  /** The running features' context kinds, in the enabled list's order. */
  context: ContextKind[];
  /** Every enabled feature's settings pages, by `order` (then the enabled list's order); ids unique. */
  settings: SettingsPage[];
  /** The parts features add to the shell's own settings pages, by `order`. */
  settingsParts: SettingsPart[];
  /** The parts features add to a project's settings page, with their feature's name, by `order`. */
  projectSettings: (ProjectSettingsPart & { feature: string })[];
  /** Customisation previews by `<feature>.<name>`. */
  previews: ReadonlyMap<string, ComponentType<CustomisationPreviewProps>>;
};

/** The feature name in a path like `../../features/<name>/ui/index.tsx`. */
const featureOf = (path: string) => path.split("/").at(-3)!;

// Array sort is stable, so equal orders keep the enabled list's order.
const byOrder = (a: { order?: number }, b: { order?: number }) => (a.order ?? 0) - (b.order ?? 0);

export function collectFeatureUis(
  found: Record<string, FeatureUi>,
  enabled: readonly string[],
): ShellUi {
  const byFeature = new Map(Object.entries(found).map(([path, ui]) => [featureOf(path), ui]));
  const uis = enabled.flatMap((name) => {
    const ui = byFeature.get(name);
    return ui ? [{ name, ui }] : [];
  });

  const sidebarTop = uis.flatMap(({ ui }) => ui.sidebarTop ?? []).sort(byOrder);
  const sidebarFoot = uis.flatMap(({ ui }) => ui.sidebarFoot ?? []).sort(byOrder);
  const sidebar = uis.flatMap(({ ui }) => ui.sidebar ?? []).sort(byOrder);

  const parts = uis.flatMap(({ name, ui }) =>
    ui.sidebarTree ? [{ name, part: ui.sidebarTree }] : [],
  );
  const rows = new Map<string, ComponentType<TreeRowProps>>();
  for (const { name, part } of parts) {
    for (const { kind, Row } of part.rows ?? []) {
      if (rows.has(kind)) {
        console.warn(`dev-hub: tree row kind "${kind}" from ${name} is already taken; ignored`);
        continue;
      }
      rows.set(kind, Row);
    }
  }
  const tree: ShellTree = {
    sources: parts.flatMap(({ part }) => part.sources ?? []),
    rows,
    rootActions: parts.flatMap(({ part }) => part.rootActions ?? []).sort(byOrder),
    wraps: parts.flatMap(({ part }) => (part.Wrap ? [part.Wrap] : [])),
  };

  const views = new Map<string, FeatureView>();
  for (const { name, ui } of uis) {
    for (const view of ui.views ?? []) {
      if (views.has(view.kind)) {
        console.warn(`dev-hub: view kind "${view.kind}" from ${name} is already taken; ignored`);
        continue;
      }
      views.set(view.kind, view);
    }
  }
  const commands = collectCommands(
    uis.map(({ name, ui }) => ({ source: name, commands: ui.commands ?? [] })),
  );
  const palette = uis.flatMap(({ ui }) => ui.palette ?? []);
  const keys = uis.flatMap(({ ui }) => ui.keys ?? []);
  const background = uis.flatMap(({ ui }) => ui.background ?? []);
  const startView = uis.find(({ ui }) => ui.startView)?.ui.startView;
  const badges = new Map<string, BadgeComponent[]>();
  for (const { on, Badge } of uis.flatMap(({ ui }) => ui.badges ?? [])) {
    badges.set(on, [...(badges.get(on) ?? []), Badge]);
  }
  const requests = new Map<string, ItemRequests>();
  for (const entry of uis.flatMap(({ ui }) => ui.requests ?? [])) {
    if (!requests.has(entry.on)) requests.set(entry.on, entry);
  }
  const controls = new Map<string, ItemControl>();
  for (const entry of uis.flatMap(({ ui }) => ui.controls ?? [])) {
    if (!controls.has(entry.on)) controls.set(entry.on, entry);
  }
  const itemActions = new Map<string, ItemActions[]>();
  for (const entry of uis.flatMap(({ ui }) => ui.itemActions ?? [])) {
    itemActions.set(entry.on, [...(itemActions.get(entry.on) ?? []), entry]);
  }
  for (const list of itemActions.values()) list.sort(byOrder);
  const tabs = new Map<string, ItemTab[]>();
  for (const { name, ui } of uis) {
    for (const tab of ui.tabs ?? []) {
      const list = tabs.get(tab.on) ?? [];
      if (list.some((t) => t.id === tab.id)) {
        console.warn(
          `dev-hub: tab "${tab.id}" on ${tab.on} from ${name} is already taken; ignored`,
        );
        continue;
      }
      tabs.set(tab.on, [...list, tab]);
    }
  }
  for (const list of tabs.values()) list.sort(byOrder);
  const toolViews = new Map<string, ComponentType<ToolViewProps>>();
  for (const { verb, View } of uis.flatMap(({ ui }) => ui.toolViews ?? [])) {
    if (!toolViews.has(verb)) toolViews.set(verb, View);
  }
  const proposalEditors = new Map<string, ProposalEditor["open"]>();
  for (const { verb, open } of uis.flatMap(({ ui }) => ui.proposalEditors ?? [])) {
    if (!proposalEditors.has(verb)) proposalEditors.set(verb, open);
  }
  const needsYou = uis.flatMap(({ ui }) => ui.needsYou ?? []);
  const mentions: MentionKind[] = [];
  for (const { name, ui } of uis) {
    for (const kind of ui.mentions ?? []) {
      if (mentions.some((k) => k.kind === kind.kind)) {
        console.warn(`dev-hub: mention kind "${kind.kind}" from ${name} is already taken; ignored`);
        continue;
      }
      mentions.push(kind);
    }
  }
  const context = uis.flatMap(({ ui }) => ui.context ?? []);
  const settings: SettingsPage[] = [];
  for (const { name, ui } of uis) {
    for (const page of ui.settings ?? []) {
      if (page.id.startsWith("hub.") || settings.some((p) => p.id === page.id)) {
        console.warn(`dev-hub: settings page "${page.id}" from ${name} is already taken; ignored`);
        continue;
      }
      settings.push(page);
    }
  }
  settings.sort(byOrder);
  const settingsParts = uis.flatMap(({ ui }) => ui.settingsParts ?? []).sort(byOrder);
  const projectSettings = uis
    .flatMap(({ name, ui }) => (ui.projectSettings ?? []).map((p) => ({ ...p, feature: name })))
    .sort(byOrder);
  const previews = new Map(
    uis.flatMap(({ name, ui }) =>
      (ui.customisationPreviews ?? []).map((p) => [`${name}.${p.name}`, p.Preview] as const),
    ),
  );
  return {
    sidebarTop,
    sidebarFoot,
    sidebar,
    tree,
    views,
    commands,
    palette,
    keys,
    background,
    startView,
    badges,
    requests,
    controls,
    itemActions,
    tabs,
    toolViews,
    proposalEditors,
    needsYou,
    mentions,
    context,
    settings,
    settingsParts,
    projectSettings,
    previews,
  };
}
