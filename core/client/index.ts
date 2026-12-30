// The browser side of core: `@dev-hub/core/client`. Imports nothing that
// needs Node; the server's types come in as types only (`../customisation.ts`
// is pure, so its constants come in too).

export type { HubEvent } from "../events.ts";
export type { VerbInfo, VerbResult } from "../server.ts";
export type { FeatureSwitch } from "../switches.ts";
export {
  OPERATORS,
  TONES,
  TONE_CHOICES,
  checkDocument,
  MAX_WHEN,
  MAX_RULES,
  type Condition,
  type Customisation,
  type NodeField,
  type RecordField,
  type ToneChoice,
  type CustomisationItem,
  type CustomisationSchema,
  type Entry,
  type Rule,
  type FlatKind,
  type Kind,
  type RulesWords,
  type TreeKind,
  MAX_DOCUMENT_BYTES,
  documentBytes,
  treeFields,
  type Subject,
  type SubjectType,
  type Tone,
} from "../customisation.ts";
export type { TryResult } from "../try-result.ts";
export { askForPairingLink, isPaired, onUnpaired, PAIRED_CHANNEL, pairFromLink } from "./person.ts";
export {
  BADGE_STYLES,
  ELEMENT_OPTIONS,
  ELEMENTS,
  elementsFor,
  LAYOUT_OPTIONS,
  LAYOUT_TONES,
  MAX_ROWS as MAX_LAYOUT_ROWS,
  PRIORITIES,
  SIZES,
  SLOTS,
  supports,
  WEIGHTS,
  type Element,
  type Layout,
  type LayoutItem,
  type LayoutKind,
  type LayoutOption,
  type LayoutRow,
  type LayoutTone,
  type Priority,
  type Slot,
} from "../layout.ts";

export {
  applyCustomised,
  customisationKey,
  customisationStore,
  loadCustomisations,
  openCustomisation,
  projectLabel,
  useCustomisation,
  type CustomiseRequest,
} from "./customisations.ts";
export type {
  AgentListing,
  AgentMakeup,
  AgentTool,
  AgentTools,
  FeatureTools,
  PromptPart,
} from "../agent-tools.ts";
export { AGENT_MAKEUP_VIEW, agentMakeupView, openAgentMakeup } from "./agent-makeup.ts";
export { agentToolsStore, applyAgentTools, loadAgentTools, useAgentTools } from "./agent-tools.ts";
export {
  holds,
  passes,
  shownEntries,
  shownLayout,
  type Fact,
  type FactValue,
  type Facts,
  type Shown,
  type ShownItem,
  type ShownRow,
} from "./when.ts";
export { commandLineText, parseCommandLine } from "../command-line.ts";
export { callVerb, errorText, VerbError } from "./call-verb.ts";
export { nameLabel } from "./labels.ts";
export { connectEvents, type EventsOptions } from "./events.ts";
export { collectFeatureUis, type ShellTree, type ShellUi } from "./discovery.ts";
export {
  collectCommands,
  creators,
  groupBy,
  isAvailable,
  shortcutsOf,
  matchScore,
  searchEntries,
  searchScore,
  type Searchable,
} from "./commands.ts";
export {
  createKeyMatcher,
  formatShortcut,
  isMac,
  isTypingTarget,
  hasCommandModifier,
  matchChord,
  parseShortcut,
  revealLabel,
  ariaShortcut,
  shortcutKeys,
  type Binding,
  type KeyInput,
  type MatchResult,
} from "./keys.ts";
export {
  focusPane,
  focusedPane,
  getActivePane,
  installShell,
  revealSidebar,
  setActivePane,
  toggleSidebar,
  useActivePane,
  type FocusOptions,
  type FocusTarget,
  type ShellControls,
} from "./shell.ts";
export {
  defineFeatureUi,
  type CommandContext,
  type FeatureCommand,
  type KeyHint,
  type PaletteItem,
  type PaletteSource,
  type FeatureUi,
  type FeatureView,
  type PaneId,
  type SettingsPage,
  type SettingsPageProps,
  type SettingsPart,
  type ProjectSettingsPart,
  type ProjectSettingsPartProps,
  type CustomisationPreview,
  type CustomisationPreviewProps,
  type SidebarSection,
  type SidebarTreePart,
  type TreeRowProps,
  type ViewRef,
} from "./feature-ui.ts";
export {
  TREE_ITEM,
  TREE_NODE,
  createExpansionStore,
  createProjectsModeStore,
  createTreeStore,
  currentRoot,
  drawnOutsideNow,
  emptyTree,
  mergeTree,
  parseTreeKey,
  projectsMode,
  revealInTree,
  shownParentOf,
  showTree,
  TreeBranch,
  treeExpansion,
  treeKey,
  treeNavKey,
  useProjectsMode,
  useDrawnOutside,
  useShownChildren,
  useTreeBranch,
  useTreeChildren,
  treeShows,
  useTreeExpanded,
  type ProjectsMode,
  type TreeClaim,
  type TreeLoad,
  type TreeNavAction,
  type TreeNode,
  type TreeRef,
  type TreeRow,
  type TreeShape,
  type TreeSnapshot,
  type TreeSource,
  type TreeStore,
} from "./tree.ts";
export {
  SETTINGS_AGENTS,
  SETTINGS_APPEARANCE,
  SETTINGS_FEATURES,
  SETTINGS_GROUPS,
  SETTINGS_PROJECT_SETTINGS,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
  answerPendingSettings,
  closeSettings,
  getSettings,
  openSettings,
  projectSettingsItem,
  readProjectSettingsItem,
  usePendingSettings,
  useSettings,
  useUnsavedSettings,
  type SettingsState,
} from "./settings.ts";
export {
  backToView,
  closeView,
  createLayoutStore,
  layoutStore,
  moveView,
  openView,
  paneBack,
  paneForward,
  usePaneSteps,
  type ViewChange,
  sameView,
  shownIn,
  useLayout,
  usePanelSizes,
  useShownIn,
  type LayoutState,
  type LayoutStore,
  type PaneSteps,
  type PaneViews,
  type PanelSizes,
} from "./layout.ts";
export { syncBrowserHistory, urlOf, viewsOfUrl } from "./browser-history.ts";
export type { HistoryEntry } from "./pane-history.ts";
export { createSharedEvents, listenToHub, type HubListener } from "./shared-events.ts";
// The appearance's pure modules (docs/specs/appearance.md), for Settings → Appearance.
export {
  COLOUR_GROUPS,
  COLOUR_TOKENS,
  GROUP_LABELS,
  NEUTRAL,
  type ColourGroup,
  type ColourTokenInfo,
  type Mode as AppearanceMode,
} from "../appearance/catalogue.ts";
export { contrast, formatColour, parseColour, type Oklch } from "../appearance/colour.ts";
export {
  contrastReport,
  describePair,
  newlyFailing,
  PAIRS as CONTRAST_PAIRS,
  type PairResult,
} from "../appearance/contrast.ts";
export { appearanceCss } from "../appearance/css.ts";
export {
  BUNDLED_FACES,
  bundledFamily,
  FAMILY_PATTERN_SOURCE,
  fontFaces,
  fontStack,
  type FontFace,
} from "../appearance/fonts.ts";
export {
  drivenBy,
  reachContrast,
  resolveAppearance,
  SCALAR_DEFAULTS,
  type Origin as TokenOrigin,
  type Resolved as ResolvedAppearance,
} from "../appearance/derive.ts";
export {
  Appearance as AppearanceSchema,
  BUNDLED_FONTS,
  DEFAULT_APPEARANCE,
  DENSITIES,
  SHADOWS,
  THEME_MODES,
  type Appearance,
  type Font,
} from "../appearance/document.ts";
export { PRESETS, type Preset, type PresetId } from "../appearance/presets.ts";
export type { AppearanceEvent, By as AppearanceBy } from "../appearance/verbs.ts";
export {
  APPEARANCE_ELEMENT_ID,
  appearanceVersion,
  applyAppearance,
  followAppearance,
  latestAppearance,
  startAppearance,
  type ThemeMode,
} from "./appearance.ts";
export {
  applyViewRequest,
  followViewRequests,
  openedByAgent,
  useViewRequests,
  viewRequestOf,
} from "./view-requests.ts";
export {
  createItemStore,
  emptyState,
  fromItems,
  observable,
  remove,
  upsert,
  useIds,
  useItem,
  useItemState,
  type Apply,
  type ItemState,
  type ItemStore,
} from "./store.ts";
export { setBadges, useBadges } from "./badges.ts";
export {
  setRequests,
  useItemRequests,
  type ItemRequests,
  type RequestEntry,
  type RequestProps,
} from "./requests.ts";
export { setControls, useItemControl, type ControlProps, type ItemControl } from "./controls.ts";
export { itemActionsFor, setItemActions, useItemActions } from "./item-actions.ts";
export { openItemTab, setTabs, useItemTab, useTabs } from "./tabs.ts";
export {
  addChip,
  atTrigger,
  contextBudget,
  matchOptions,
  optionKey,
  pickable,
  pickHint,
  PICK_KEEP,
  recentContext,
  addToChat,
  readKeptChips,
  addToChatDraft,
  sentOption,
  setContextKinds,
  useContextDraft,
  useContextKinds,
  useContextSearch,
  useRecentContext,
  usePicking,
  startPicking,
  stopPicking,
  type PickItem,
  type AddResult,
  type ContextModeSpec,
  type PickSession,
  type PickSearch,
  type ContextChip,
  type ContextDraft,
  type TakeOptions,
  type ContextKind,
  type ContextOption,
} from "./context.ts";
export {
  chatKey,
  clearChatDraft,
  onChatGone,
  resetChatDrafts,
  useKeptState,
} from "./chat-drafts.ts";
export { addToTarget, backToChat, useAddTarget } from "./add-to-chat.ts";
export {
  useAttachments,
  type Attachments,
  type DraftFile,
  type DraftImage,
} from "./attachments.ts";
export {
  forgetChatTargets,
  forgetOpenedFrom,
  setCoveredPane,
  openedFrom,
  PaneProvider,
  recordOpenedFrom,
  registerComposer,
  useChatShown,
  usePaneId,
  type ChatTarget,
  type ResolvedTarget,
} from "./chat-targets.ts";
export { linesHash, splitLines, visible } from "../text.ts";
export {
  CONTEXT_ITEMS_MAX,
  contextBlock,
  FULL_MAX,
  numberedLines,
  splitContext,
  type ContextChat,
  type ContextMode,
  type SentContextItem,
} from "../context-block.ts";
export { setToolViews, useToolViews } from "./tool-views.ts";
export {
  setProposalEditors,
  useProposalEditor,
  useProposalEditors,
  type ProposalEditor,
} from "./proposal-editors.ts";
export {
  needsYouKind,
  needsYouNow,
  setNeedsYouKinds,
  subscribeNeedsYou,
  useNeedsYouCount,
  type NeedsYouCardProps,
  type NeedsYouEntry,
  type NeedsYouGone,
  type NeedsYouItem,
  type NeedsYouKind,
} from "./needs-you.ts";
export {
  Mention,
  MentionScopeProvider,
  openMention,
  setMentions,
  useMentionChat,
  useMentionKinds,
  useMentionScope,
  type MentionProps,
  type MentionKind,
} from "./mentions.ts";
export {
  MENTION_GUIDE,
  findMentions,
  formatLineRange,
  formatMention,
  matchAll,
  splitLineRange,
  type LineRange,
  parseMention,
  type MentionFinder,
  type MentionMatch,
  type MentionRef,
  type MentionScope,
} from "../mentions.ts";
export type {
  BadgeComponent,
  ItemActions,
  ItemBadge,
  ItemTab,
  ToolView,
  ToolViewProps,
} from "./feature-ui.ts";
export { createFileTreeStore, type FileTreeStore } from "./file-tree.ts";
