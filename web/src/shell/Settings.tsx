// The shell's Settings (core, not a feature: a feature could switch itself
// off): one floating page, the same size on every page. A navigation column
// lists the pages in labelled groups; the chosen page shows beside it under
// its title and one line on what it holds. Only the page's content scrolls.
//
// Pages: the shell's own (Features, Projects, Project settings, Agents) and those the running
// features register (`defineFeatureUi({ settings })`), which come and go as a
// feature is switched (`hub.features`). `openSettings(page, item?)` from
// `@dev-hub/core/client` opens it from anywhere; the palette has a command
// per page. On a phone it fills the screen: the navigation first, then the
// page with a back control. An entry may open a view instead of a page (a
// feature's `view`): choosing it closes Settings and shows the view in the
// center.

import {
  SETTINGS_AGENTS,
  SETTINGS_APPEARANCE,
  SETTINGS_FEATURES,
  SETTINGS_GROUPS,
  SETTINGS_PROJECT_SETTINGS,
  SETTINGS_PROJECTS,
  answerPendingSettings,
  closeSettings,
  focusPane,
  groupBy,
  openSettings,
  openView,
  usePendingSettings,
  useSettings,
  type SettingsPage,
} from "@dev-hub/core/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  cn,
} from "@dev-hub/core/ui";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  BotIcon,
  ChevronRightIcon,
  FolderCogIcon,
  PaletteIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  ToggleRightIcon,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { useShellUi } from "../features.ts";
import { AgentsSettings } from "./Agents.tsx";
import { AgentAppearanceNotice } from "./appearance/AgentNotice.tsx";
import { AppearanceSettings } from "./appearance/AppearanceSettings.tsx";
import { FeatureSwitches } from "./FeatureSwitches.tsx";
import { IconButton } from "./Pane.tsx";
import { ProjectSettings, ProjectsSettings } from "./Projects.tsx";
import { useNarrow } from "./use-narrow.ts";

/** The shell's own pages; the features' sit among them by `order`. */
const SHELL_PAGES: SettingsPage[] = [
  {
    id: SETTINGS_FEATURES,
    title: "Features",
    description:
      "Turn features on or off for yourself. Each change applies at once and is kept for next time.",
    group: SETTINGS_GROUPS.general,
    order: 0,
    icon: ToggleRightIcon,
    keywords: ["turn on", "turn off", "enable", "disable", "switch"],
    Page: FeatureSwitches,
  },
  {
    id: SETTINGS_APPEARANCE,
    title: "Appearance",
    description:
      "dev-hub's look for every window: light or dark, colours, corners, text size and " +
      "spacing. Agents can change it too; you see each change and can undo it.",
    group: SETTINGS_GROUPS.general,
    order: 1,
    icon: PaletteIcon,
    keywords: ["theme", "colours", "colors", "dark mode", "light mode", "font", "radius"],
    Page: AppearanceSettings,
  },
  {
    id: SETTINGS_PROJECTS,
    title: "Projects",
    description:
      "The folders you work in with Claude: add one, rename it, point it at another folder, " +
      "hide or remove it.",
    group: SETTINGS_GROUPS.work,
    order: 100,
    icon: FolderCogIcon,
    keywords: ["folders", "repositories", "add", "rename", "remove", "hidden"],
    Page: ProjectsSettings,
  },
  {
    id: SETTINGS_PROJECT_SETTINGS,
    title: "Project settings",
    description: "Choose a project, then what each feature holds and shows there.",
    group: SETTINGS_GROUPS.work,
    order: 101,
    icon: SlidersHorizontalIcon,
    keywords: ["customise", "fields", "states", "card", "structure", "connectors"],
    Page: ProjectSettings,
  },
  {
    id: SETTINGS_AGENTS,
    title: "Agents",
    description:
      "Choose which of dev-hub's tools each agent gets, per feature. Agents never approve, and " +
      "only you change these.",
    group: SETTINGS_GROUPS.agents,
    order: 200,
    icon: BotIcon,
    keywords: ["tools", "permissions", "read", "write", "prompt"],
    Page: () => <AgentsSettings onShow={closeSettings} />,
  },
];

/** Every page Settings shows: the shell's and the running features', by `order` (the shell's first on a tie). */
export function settingsPages(features: readonly SettingsPage[]): SettingsPage[] {
  return [...SHELL_PAGES, ...features].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** The gear; `labelled` shows its name too, as a footer row, where nothing else points to Settings (the phone sheet). */
export function SettingsButton({ labelled = false }: { labelled?: boolean }) {
  if (labelled) {
    return (
      <Button
        variant="ghost"
        size="xs"
        className="w-full justify-start text-muted-foreground"
        onClick={() => openSettings()}
      >
        <SettingsIcon />
        Settings
      </Button>
    );
  }
  return (
    <IconButton label="Settings" onClick={() => openSettings()}>
      <SettingsIcon />
    </IconButton>
  );
}

/**
 * One size on every page: the window less 1rem on each side (1.5rem from `lg`), at most
 * 96rem wide and 72rem tall, centred (T-110). Below `md` it fills the screen.
 */
const SIZE =
  "inset-4 m-auto h-auto max-h-288 w-auto max-w-384 translate-x-0 translate-y-0 sm:max-w-384 lg:inset-6 " +
  "max-md:inset-0 max-md:max-h-none max-md:max-w-none max-md:rounded-none";

const pageButton = (root: ParentNode | null | undefined, id: string) =>
  root?.querySelector<HTMLElement>(`[data-settings-page="${CSS.escape(id)}"]`);

/** The one Settings dialog; render it once in the shell. */
export function SettingsDialog() {
  const { open, page, item } = useSettings();
  const narrow = useNarrow();
  const features = useShellUi().settings;
  const pages = useMemo(() => settingsPages(features), [features]);
  // A page whose feature was switched off is gone: the first page takes its place (a phone
  // shows the list).
  const asked = pages.find((p) => p.id === page);
  // An entry that opens a view (the navigation's, or `openSettings(id)`): Settings closes
  // and the center shows it. An unsaved edit was asked about before the move got here.
  const leaving = open && asked?.view ? asked.view : null;
  useLayoutEffect(() => {
    if (!leaving) return;
    closeSettings({ discard: true });
    openView(leaving, "center");
    focusPane("center");
  }, [leaving]);
  const current = (asked?.Page ? asked : undefined) ?? (narrow ? null : pages.find((p) => p.Page));
  const currentId = current?.id ?? null;
  const content = useRef<HTMLDivElement>(null);

  // On a phone the page replaces the list and the other way round: focus follows, to the
  // page's heading, or back to the entry the user came from.
  const last = useRef<{ open: boolean; id: string | null }>({ open: false, id: null });
  useEffect(() => {
    const prev = last.current;
    last.current = { open, id: currentId };
    if (!open || !prev.open || !narrow || prev.id === currentId) return;
    const root = content.current;
    const target = currentId
      ? root?.querySelector<HTMLElement>("[data-settings-heading]")
      : ((prev.id ? pageButton(root, prev.id) : null) ??
        root?.querySelector<HTMLElement>("[data-settings-page]"));
    target?.focus();
  }, [open, currentId, narrow]);

  return (
    <Dialog
      open={open && !leaving}
      onOpenChange={(next) => {
        if (!next) closeSettings();
      }}
    >
      <DialogContent
        ref={content}
        className={cn("flex gap-0 overflow-hidden p-0", SIZE)}
        // Focus starts on the current page's entry, so the arrow keys move from there; a page
        // that focused a field of its own (e.g. "Add a folder") keeps it.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const root = content.current;
          if (root?.contains(document.activeElement) && document.activeElement !== root) return;
          const target =
            (currentId ? pageButton(root, currentId) : null) ??
            root?.querySelector<HTMLElement>(
              currentId ? "[data-settings-heading]" : "[data-settings-page]",
            );
          (target ?? root)?.focus();
        }}
      >
        <DialogTitle className="sr-only">Settings</DialogTitle>
        <DialogDescription className="sr-only">
          Choices for your dev-hub, in pages. Each applies at once.
        </DialogDescription>
        {(!narrow || !current) && (
          <Navigation pages={pages} current={currentId} narrow={narrow} onChoose={openSettings} />
        )}
        {current && (
          <PageFrame
            key={current.id}
            page={current}
            item={item}
            onBack={narrow ? () => openSettings() : undefined}
          />
        )}
        {/* An agent's appearance change, here while the dialog hides the rest. */}
        <AgentAppearanceNotice place="settings" />
      </DialogContent>
      <UnsavedGuard />
    </Dialog>
  );
}

/**
 * A page holds an unsaved edit (`useUnsavedSettings`) and the user asked to
 * leave it: ask once, then go where they asked or stay.
 */
function UnsavedGuard() {
  const pending = usePendingSettings();
  return (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => !open && answerPendingSettings(false)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard your unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription>
            This page has an edit that isn't saved yet. Leaving it now loses the edit.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => answerPendingSettings(true)}>
            Discard changes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const MOVES: Record<string, (at: number, count: number) => number> = {
  ArrowDown: (at, count) => (at + 1) % count,
  ArrowUp: (at, count) => (at - 1 + count) % count,
  Home: () => 0,
  End: (_, count) => count - 1,
};

/** The pages in their groups. Arrow keys, Home and End move between entries; Enter chooses. */
function Navigation({
  pages,
  current,
  narrow,
  onChoose,
}: {
  pages: readonly SettingsPage[];
  current: string | null;
  narrow: boolean;
  onChoose: (id: string) => void;
}) {
  const id = useId();
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const move = MOVES[event.key];
    if (!move) return;
    const entries = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-settings-page]")];
    const at = entries.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    entries[move(at, entries.length)]?.focus();
  };
  return (
    <div
      className={cn(
        "flex min-h-0 shrink-0 flex-col bg-sidebar text-sidebar-foreground",
        narrow ? "w-full" : "w-56 border-r",
      )}
    >
      {/* The dialog's title is read from the hidden one; this is its visible copy. */}
      <p aria-hidden className="shrink-0 px-5 pt-4 pb-3 text-base font-medium">
        Settings
      </p>
      <nav
        aria-label="Settings pages"
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 pb-4"
        onKeyDown={onKeyDown}
      >
        {groupBy(pages, (p) => p.group).map(([group, list], g) => (
          <div
            key={group}
            role="group"
            aria-labelledby={`${id}-${g}`}
            className="flex flex-col gap-1"
          >
            <p
              id={`${id}-${g}`}
              className="px-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"
            >
              {group}
            </p>
            <ul className="flex flex-col gap-0.5">
              {list.map(({ id: page, title, description, icon: Icon, view }) => (
                <li key={page}>
                  <Button
                    variant="ghost"
                    size={narrow ? "default" : "sm"}
                    data-settings-page={page}
                    // An entry that leaves Settings for a view says so: its line on hover,
                    // and an arrow out in place of the page chevron.
                    title={view ? description : undefined}
                    aria-current={page === current ? "page" : undefined}
                    className={cn(
                      "w-full justify-start gap-2 font-normal",
                      page === current &&
                        "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
                    )}
                    onClick={() => onChoose(page)}
                  >
                    {Icon ? <Icon className="text-muted-foreground" /> : null}
                    <span className="min-w-0 flex-1 truncate text-start">{title}</span>
                    {view ? (
                      <ArrowUpRightIcon className="text-muted-foreground" aria-hidden />
                    ) : narrow ? (
                      <ChevronRightIcon className="text-muted-foreground" />
                    ) : null}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
    </div>
  );
}

/** One page: its title and line stay put; its content scrolls. */
function PageFrame({
  page,
  item,
  onBack,
}: {
  page: SettingsPage;
  item: string | undefined;
  onBack?: () => void;
}) {
  const id = useId();
  const { Page } = page;
  const frame = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const shown = useRef(item);
  // Another item of the page (a list's row, then back) starts at the top; a page that
  // scrolls to a section of its own does so after this.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [item]);
  // The control that led there is gone with the old content: focus goes to the heading
  // unless the page put it somewhere itself.
  useEffect(() => {
    if (shown.current === item) return;
    shown.current = item;
    const active = document.activeElement;
    if (!active || !frame.current?.contains(active)) {
      frame.current?.querySelector<HTMLElement>("[data-settings-heading]")?.focus();
    }
  }, [item]);
  return (
    <section
      ref={frame}
      aria-labelledby={id}
      data-settings-shown={page.id}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      {/* Room on the right for the dialog's close button. */}
      <header
        className={cn(
          "flex shrink-0 items-start gap-1 border-b py-4 pr-12",
          onBack ? "pl-2" : "pl-6",
        )}
      >
        {onBack && (
          <IconButton label="All settings" onClick={onBack}>
            <ArrowLeftIcon />
          </IconButton>
        )}
        <div className="flex min-w-0 flex-col gap-1">
          <h3
            id={id}
            tabIndex={-1}
            data-settings-heading
            className={cn("text-base font-medium outline-none", onBack && "pt-1")}
          >
            {page.title}
          </h3>
          <p className="text-sm text-muted-foreground">{page.description}</p>
        </div>
      </header>
      <div
        ref={scroller}
        data-settings-content
        // A container: a page lays itself out by its own width (`@md:`…), never the
        // window's, which Settings' list shares (T-110).
        className={cn(
          "@container/settings min-h-0 flex-1 overflow-y-auto py-5",
          onBack ? "px-4" : "px-6",
        )}
      >
        {Page ? <Page item={item} /> : null}
      </div>
    </section>
  );
}
