// The shell's keyboard layer: the command registry (the shell's commands,
// then the enabled features'), the global key handler, the command palette
// (mod+K) and the shortcuts overlay (?). Mounted once whatever the layout, it
// also hosts the features' background components. It never names a feature.

import {
  collectCommands,
  createKeyMatcher,
  focusPane,
  groupBy,
  hasCommandModifier,
  isAvailable,
  isMac,
  isTypingTarget,
  matchChord,
  openSettings,
  parseShortcut,
  searchEntries,
  shortcutsOf,
  type FeatureCommand,
  type PaletteItem,
  type PaletteSource,
  type PaneId,
} from "@dev-hub/core/client";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Shortcut,
} from "@dev-hub/core/ui";
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useShellUi } from "../features.ts";
import { usePaneFocus } from "./pane-focus.ts";
import { settingsPages } from "./Settings.tsx";
import { commandContext, settingsCommands, shellCommands } from "./shell-commands.ts";

/** Inside these, a key belongs to the open dialog or menu: only Ctrl/⌘ chords reach the shell. */
const OWNS_KEYS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** A stable key per background component, so switching a feature remounts only its own. */
const backgroundKeys = new WeakMap<object, number>();
let nextKey = 0;
const keyOf = (component: object) => {
  if (!backgroundKeys.has(component)) backgroundKeys.set(component, nextKey++);
  return backgroundKeys.get(component)!;
};

export function CommandLayer() {
  const [palette, setPalette] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const shellUi = useShellUi();
  const commands = useMemo(
    () =>
      collectCommands([
        {
          source: "shell",
          commands: [
            ...shellCommands({
              openPalette: () => {
                setShortcuts(false);
                setPalette((open) => !open);
              },
              openShortcuts: () => {
                setPalette(false);
                setShortcuts(true);
              },
            }),
            // A page per command, the features' pages among them while they run.
            ...settingsCommands(settingsPages(shellUi.settings), (page) => {
              setPalette(false);
              setShortcuts(false);
              openSettings(page);
            }),
          ],
        },
        { source: "features", commands: shellUi.commands },
      ]),
    [shellUi.commands, shellUi.settings],
  );

  usePaneFocus();

  useEffect(() => {
    const byId = new Map(commands.map((c) => [c.id, c]));
    const matcher = createKeyMatcher(
      commands.flatMap((c) => shortcutsOf(c).map((shortcut) => ({ id: c.id, shortcut }))),
      isMac,
    );
    const kept = commands
      .filter((c) => c.keepsKeys)
      .flatMap((c) => shortcutsOf(c).flatMap(parseShortcut));
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target as Element | null;
      const typing = isTypingTarget(target) || Boolean(target?.closest?.(OWNS_KEYS));
      if (event.repeat) {
        // A held key runs nothing again, here or in the browser.
        const held = kept.some(
          (chord) => (!typing || hasCommandModifier(chord)) && matchChord(chord, event, isMac),
        );
        if (held) event.preventDefault();
        return;
      }
      // Esc in a pane's field nobody else used it for: step out of the field
      // to the pane, where two-key shortcuts work again.
      if (event.key === "Escape" && isTypingTarget(target) && !target?.closest(OWNS_KEYS)) {
        const content = target
          ?.closest("[data-pane]")
          ?.querySelector<HTMLElement>("[data-pane-content]");
        if (content) {
          event.preventDefault();
          content.focus();
          return;
        }
      }
      const result = matcher.handle(event, typing, Date.now());
      if (result.kind === "pending") {
        event.preventDefault();
        return;
      }
      if (result.kind !== "match") return;
      const command = byId.get(result.id);
      const ctx = commandContext();
      if (!command) return;
      if (!isAvailable(command, ctx)) {
        if (command.keepsKeys) event.preventDefault();
        return;
      }
      event.preventDefault();
      command.run(ctx);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commands]);

  return (
    <>
      {shellUi.background.map((Background) => (
        <Background key={keyOf(Background)} />
      ))}
      {palette ? <CommandPalette commands={commands} onClose={() => setPalette(false)} /> : null}
      <ShortcutsOverlay commands={commands} open={shortcuts} onOpenChange={setShortcuts} />
    </>
  );
}

// --- The palette -----------------------------------------------------------------

/** Mounted while open, so its context is the one from when it opened. */
function CommandPalette({
  commands,
  onClose,
}: {
  commands: readonly FeatureCommand[];
  onClose: () => void;
}) {
  const [ctx] = useState(commandContext);
  const sources = useShellUi().palette;
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [open, setOpen] = useState(true);
  // What to do once the dialog has closed and handed focus back.
  const after = useRef<(() => void) | null>(null);
  const openers = useRef(new Map<string, PaletteItem>());

  const available = useMemo(
    () =>
      commands.filter((c) => isAvailable(c, ctx)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    [commands, ctx],
  );
  const shown = query.trim() ? searchEntries(query, available) : available;
  const groups = query.trim()
    ? ([["Commands", shown]] as [string, FeatureCommand[]][])
    : groupBy(shown, (c) => c.group);

  const finish = (run: () => void) => {
    after.current = run;
    setOpen(false);
  };
  const openItem = (item: PaletteItem, pane: PaneId) =>
    finish(() => {
      item.open(pane);
      focusPane(pane);
    });

  const onKeyDown = (event: KeyboardEvent) => {
    const mod = isMac ? event.metaKey : event.ctrlKey;
    if (event.key !== "Enter" || !mod) return;
    const item = openers.current.get(selected);
    if (!item) return;
    event.preventDefault();
    openItem(item, "right");
  };

  return (
    <Dialog
      open={open}
      // Unmounts once closed and focus is handed back (onCloseAutoFocus).
      onOpenChange={setOpen}
    >
      <DialogContent
        showCloseButton={false}
        className="top-1/4 flex max-h-2/3 translate-y-0 flex-col gap-0 overflow-hidden rounded-xl! p-0 sm:max-w-xl"
        // Focus goes back where it was first; the command runs once the
        // dialog and its focus trap are gone, so it can move focus itself.
        onCloseAutoFocus={() => {
          const run = after.current;
          after.current = null;
          onClose();
          if (run) requestAnimationFrame(run);
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>Command palette</DialogTitle>
          <DialogDescription>Run a command or open a session.</DialogDescription>
        </DialogHeader>
        <Command
          shouldFilter={false}
          loop
          value={selected}
          onValueChange={setSelected}
          onKeyDown={onKeyDown}
        >
          <CommandInput
            placeholder="Run a command or open a session…"
            value={query}
            onValueChange={setQuery}
          />
          {/* Shrinks in a short window, where the palette's two thirds of the height bind. */}
          <CommandList className="max-h-96">
            <CommandEmpty>Nothing matches “{query}”.</CommandEmpty>
            {groups.map(([group, list]) => (
              <CommandGroup key={group} heading={group}>
                {list.map((command) => (
                  <CommandItem
                    key={command.id}
                    value={`command:${command.id}`}
                    onSelect={() => finish(() => command.run(ctx))}
                  >
                    <span className="min-w-0 flex-1 truncate">{command.title}</span>
                    {command.shortcut ? (
                      <CommandShortcut className="tracking-normal">
                        <Shortcut keys={command.shortcut} />
                      </CommandShortcut>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
            {sources.map((source) => (
              <SourceGroup
                key={source.id}
                source={source}
                query={query}
                register={(value, item) => openers.current.set(value, item)}
                onOpen={(item) => openItem(item, "center")}
              />
            ))}
          </CommandList>
          <PaletteFooter />
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function SourceGroup({
  source,
  query,
  register,
  onOpen,
}: {
  source: PaletteSource;
  query: string;
  register: (value: string, item: PaletteItem) => void;
  onOpen: (item: PaletteItem) => void;
}) {
  const items = source.useItems();
  const shown = searchEntries(query, items, query.trim() ? 20 : 8);
  if (shown.length === 0) return null;
  return (
    <CommandGroup heading={source.group}>
      {shown.map((item) => {
        const value = `${source.id}:${item.id}`;
        register(value, item);
        return (
          <CommandItem key={item.id} value={value} onSelect={() => onOpen(item)}>
            <span className="min-w-0 flex-1 truncate">{item.title}</span>
            {item.detail ? (
              <span className="max-w-2/5 shrink-0 truncate text-xs text-muted-foreground">
                {item.detail}
              </span>
            ) : null}
          </CommandItem>
        );
      })}
    </CommandGroup>
  );
}

function PaletteFooter() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1">
        <Shortcut keys="enter" /> run or open
      </span>
      <span className="inline-flex items-center gap-1">
        <Shortcut keys="mod+enter" /> open on the right
      </span>
      <span className="inline-flex items-center gap-1">
        <Shortcut keys="escape" /> close
      </span>
    </div>
  );
}

// --- The shortcuts overlay ----------------------------------------------------------

function ShortcutsOverlay({
  commands,
  open,
  onOpenChange,
}: {
  commands: readonly FeatureCommand[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const shellUi = useShellUi();
  const rows = [
    ...[...commands]
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .flatMap((c) =>
        c.shortcut ? [{ group: c.group, title: c.title, shortcut: c.shortcut, also: c.also }] : [],
      ),
    ...shellUi.keys.map((key) => ({ ...key, also: undefined })),
    {
      group: "Command palette",
      title: "Open on the right",
      shortcut: "mod+enter",
      also: undefined,
    },
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>
            Two-key shortcuts like <Shortcut keys="g s" /> work outside text fields. Everything else
            is in the command palette, <Shortcut keys="mod+k" />.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {groupBy(rows, (r) => r.group).map(([group, list]) => (
            <section key={group} aria-labelledby={`keys-${group}`} className="flex flex-col gap-1">
              <h3 id={`keys-${group}`} className="text-xs font-medium text-muted-foreground">
                {group}
              </h3>
              <dl className="flex flex-col">
                {list.map((row) => (
                  <div
                    key={`${row.title}-${row.shortcut}`}
                    className="flex min-w-0 items-center justify-between gap-3 py-1 text-sm"
                  >
                    <dt className="min-w-0 truncate">{row.title}</dt>
                    <dd className="flex shrink-0 items-center gap-1.5">
                      <Shortcut keys={row.shortcut} />
                      {row.also?.map((keys) => (
                        <Fragment key={keys}>
                          <span className="text-xs text-muted-foreground">or</span>
                          <Shortcut keys={keys} />
                        </Fragment>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
