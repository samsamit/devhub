// The project filter: all projects, several or one (T-116 proposal 2). A
// Popover holding a searchable Command list with checkboxes; "All projects"
// on top; the highlighted row offers Only (also Shift+Enter); hidden projects
// in a folded group. Unticking the last project goes back to All, so the view
// is never empty; ticking every visible one by hand becomes All.

import {
  Button,
  Checkbox,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from "@dev-hub/core/ui";
import { ChevronDownIcon, ChevronRightIcon, FolderIcon } from "lucide-react";
import { useState } from "react";
import type { Project } from "./data.ts";
import type { Selection } from "./params.ts";

/** The selection after toggling one project. */
export function toggled(selection: Selection, id: string, visible: readonly Project[]): Selection {
  const current = selection === "all" ? visible.map((p) => p.id) : [...selection];
  const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
  if (next.length === 0) return "all";
  const allVisible = visible.length > 0 && visible.every((p) => next.includes(p.id));
  const anyHidden = next.some((x) => !visible.some((p) => p.id === x));
  return allVisible && !anyHidden ? "all" : next;
}

/** What the button says: the names (truncated by the button), or All. */
export function filterLabel(
  selection: Selection,
  visible: readonly Project[],
  hidden: readonly Project[],
): string {
  if (selection === "all") return "All projects";
  const names = [...visible, ...hidden].filter((p) => selection.includes(p.id)).map((p) => p.name);
  const allVisible = visible.length > 0 && visible.every((p) => selection.includes(p.id));
  if (allVisible) {
    const extra = names.length - visible.length;
    return `All + ${extra} hidden`;
  }
  return names.join(", ") || "All projects";
}

export function ProjectFilter({
  selection,
  visible,
  hidden,
  onChange,
}: {
  selection: Selection;
  visible: readonly Project[];
  hidden: readonly Project[];
  onChange: (next: Selection) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState("");
  const [showHidden, setShowHidden] = useState(
    () => selection !== "all" && hidden.some((p) => selection.includes(p.id)),
  );
  const ticked = (id: string) =>
    selection === "all" ? visible.some((p) => p.id === id) : selection.includes(id);
  const label = filterLabel(selection, visible, hidden);
  const some = selection !== "all";

  const row = (p: Project) => (
    <CommandItem
      key={p.id}
      value={`project:${p.id}`}
      keywords={[p.name]}
      onSelect={() => onChange(toggled(selection, p.id, visible))}
      className="group/row gap-2"
      data-project={p.id}
    >
      <Checkbox checked={ticked(p.id)} tabIndex={-1} aria-hidden className="pointer-events-none" />
      <span className="min-w-0 flex-1 truncate" title={p.name}>
        {p.name}
      </span>
      <Button
        variant="ghost"
        size="xs"
        aria-label={`Only ${p.name}`}
        className={cn(
          "h-5 px-1.5 text-xs opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100",
          active === `project:${p.id}` && "opacity-100",
        )}
        onPointerDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          onChange([p.id]);
          setOpen(false);
        }}
      >
        Only
      </Button>
    </CommandItem>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="max-w-64 min-w-0 justify-start"
              aria-label={`Projects: ${label}`}
              data-project-filter
            >
              <FolderIcon />
              <span className="min-w-0 truncate">{label}</span>
              <ChevronDownIcon className="ml-auto opacity-60" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" className="w-72 p-0">
        <Command
          value={active}
          onValueChange={setActive}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.shiftKey && active.startsWith("project:")) {
              e.preventDefault();
              onChange([active.slice("project:".length)]);
              setOpen(false);
            }
          }}
        >
          <CommandInput placeholder="Search projects" />
          <CommandList>
            <CommandEmpty>No project matches.</CommandEmpty>
            <CommandGroup>
              <CommandItem value="all" onSelect={() => onChange("all")} className="gap-2">
                <Checkbox
                  checked={selection === "all" ? true : some ? "indeterminate" : false}
                  tabIndex={-1}
                  aria-hidden
                  className="pointer-events-none"
                />
                <span className="flex-1 font-medium">All projects</span>
                <span className="text-xs text-muted-foreground tabular-nums">{visible.length}</span>
              </CommandItem>
              {visible.map(row)}
            </CommandGroup>
            {hidden.length > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    value="hidden-projects"
                    onSelect={() => setShowHidden((v) => !v)}
                    className="gap-2 text-muted-foreground"
                    aria-expanded={showHidden}
                  >
                    <ChevronRightIcon
                      className={cn("transition-transform", showHidden && "rotate-90")}
                    />
                    Hidden projects ({hidden.length})
                  </CommandItem>
                  {showHidden && hidden.map(row)}
                </CommandGroup>
              </>
            )}
          </CommandList>
          <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">
            Enter ticks · Shift+Enter only this one
          </p>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
