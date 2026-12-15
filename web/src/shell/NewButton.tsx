// The sidebar's New button: what the running features can make (a session,
// a ticket, a room), from the commands they mark with `create`. One such
// command: the button runs it directly, under the command's own name and
// with its shortcut. Several: a menu of them, each by its label with its
// shortcut beside it. None: no button. It never names a feature.

import {
  ariaShortcut,
  creators,
  formatShortcut,
  isAvailable,
  isMac,
  useActivePane,
  useLayout,
  type FeatureCommand,
} from "@dev-hub/core/client";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  Shortcut,
  SidebarButton,
} from "@dev-hub/core/ui";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { useMemo, useRef } from "react";
import { useShellUi } from "../features.ts";
import { commandContext } from "./shell-commands.ts";

function run(command: FeatureCommand) {
  const ctx = commandContext();
  if (isAvailable(command, ctx)) command.run(ctx);
}

/** `onAction` runs when a menu entry was chosen (the phone's sheet closes on it). */
export function NewButton({ onAction }: { onAction?: () => void }) {
  const { commands } = useShellUi();
  const list = useMemo(() => creators(commands), [commands]);
  // The entry chosen, run once the menu has closed: it puts focus somewhere (a pane, a
  // dialog), which the closing menu would otherwise take back.
  const chosen = useRef<FeatureCommand | null>(null);
  // What a command's `when` reads: the one button follows it.
  useLayout();
  useActivePane();
  const [only] = list;
  if (!only) return null;
  if (list.length === 1) {
    const { title, shortcut } = only;
    return (
      <SidebarButton
        variant="outline"
        data-sidebar-new="one"
        disabled={!isAvailable(only, commandContext())}
        aria-keyshortcuts={shortcut ? ariaShortcut(shortcut, isMac) : undefined}
        title={shortcut ? `${title} (${formatShortcut(shortcut, isMac)})` : undefined}
        onClick={() => run(only)}
        icon={<PlusIcon className="text-foreground" />}
        trailing={shortcut ? <Shortcut keys={shortcut} compact /> : null}
      >
        {title}
      </SidebarButton>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarButton
          variant="outline"
          data-sidebar-new="menu"
          icon={<PlusIcon className="text-foreground" />}
          trailing={<ChevronDownIcon className="text-muted-foreground" aria-hidden />}
        >
          New
        </SidebarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="min-w-(--radix-dropdown-menu-trigger-width)"
        onCloseAutoFocus={(event) => {
          const command = chosen.current;
          if (!command) return;
          chosen.current = null;
          event.preventDefault();
          run(command);
          onAction?.();
        }}
      >
        <Entries list={list} onChoose={(command) => (chosen.current = command)} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Rendered only while the menu is open, so what applies is read at that moment. */
function Entries({
  list,
  onChoose,
}: {
  list: readonly FeatureCommand[];
  onChoose: (command: FeatureCommand) => void;
}) {
  const ctx = commandContext();
  return list.map((command) => {
    const Icon = command.create?.icon;
    return (
      <DropdownMenuItem
        key={command.id}
        disabled={!isAvailable(command, ctx)}
        onSelect={() => onChoose(command)}
      >
        {Icon ? <Icon /> : null}
        {command.create?.label}
        {command.shortcut ? (
          <DropdownMenuShortcut>{formatShortcut(command.shortcut, isMac)}</DropdownMenuShortcut>
        ) : null}
      </DropdownMenuItem>
    );
  });
}
