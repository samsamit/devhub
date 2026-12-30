// The board's filter bar (T-109): a search field, a Filter menu with a submenu
// per subject (filters.ts) whose values check on and off, the picks as chips
// that remove, "n of m" while filtering, and Clear all. What it sets is kept
// per project in this browser; the board narrows as it changes.

import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@dev-hub/core/ui";
import { ListFilterIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Structure } from "../structure.ts";
import { ticketsStore } from "./data.ts";
import {
  NO_FILTERS,
  facetsOf,
  isFiltering,
  livePicks,
  pruned,
  setFilters,
  textValues,
  type Facet,
  type FacetValue,
  type Filters,
} from "./filters.ts";

export function FilterBar(props: {
  projectId: string;
  structure: Structure;
  filters: Filters;
  /** While filtering: how many tickets show, of how many. */
  count: { shown: number; total: number } | null;
}) {
  const { projectId, structure, filters, count } = props;
  const facets = facetsOf(structure);
  const live = useMemo(() => livePicks(filters, structure), [filters, structure]);
  const search = useRef<HTMLInputElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  // Picks that are gone are forgotten with any change.
  const set = (next: Partial<Filters>) =>
    setFilters(projectId, pruned({ ...filters, ...next }, structure));
  const toggle = (on: string, value: string) => {
    const was = Object.hasOwn(filters.picks, on) ? filters.picks[on]! : [];
    const next = was.includes(value) ? was.filter((v) => v !== value) : [...was, value];
    set({ picks: { ...filters.picks, [on]: next } });
  };
  const active = isFiltering(filters);
  const said = count ? countWords(count) : "";
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
      <InputGroup className="h-7 w-56 max-w-full">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          ref={search}
          value={filters.q}
          placeholder="Search tickets"
          aria-label="Search tickets"
          title="Every word must appear in a ticket's key, title or a one-line field"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => set({ q: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || filters.q === "") return;
            e.stopPropagation();
            set({ q: "" });
          }}
        />
        {filters.q !== "" && (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              aria-label="Clear the search"
              onClick={() => {
                set({ q: "" });
                search.current?.focus();
              }}
            >
              <XIcon />
            </InputGroupButton>
          </InputGroupAddon>
        )}
      </InputGroup>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={filterButton} variant="outline" size="xs" className="h-7">
            <ListFilterIcon />
            Filter
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          {facets.map((facet) => (
            <DropdownMenuSub key={facet.on}>
              <DropdownMenuSubTrigger title={facet.label}>
                <span className="truncate">{facet.label}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-80 w-56 overflow-y-auto">
                <Values
                  projectId={projectId}
                  facet={facet}
                  picked={Object.hasOwn(filters.picks, facet.on) ? filters.picks[facet.on]! : []}
                  toggle={(v) => toggle(facet.on, v)}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {live.map(([facet, values]) => {
        const words = `${facet.label}: ${values.map((v) => labelOf(facet, v)).join(", ")}`;
        return (
          <Badge
            key={facet.on}
            variant="secondary"
            className="h-6 max-w-64 min-w-0 gap-0.5 pr-0 font-normal"
            title={words}
          >
            <span className="truncate">{words}</span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove filter ${words}`}
              onClick={() => {
                set({ picks: { ...filters.picks, [facet.on]: [] } });
                filterButton.current?.focus();
              }}
            >
              <XIcon />
            </Button>
          </Badge>
        );
      })}
      {active && (
        <>
          {count && (
            <span className="text-xs text-muted-foreground tabular-nums" aria-hidden>
              {said}
            </span>
          )}
          <Button
            variant="ghost"
            size="xs"
            className="text-muted-foreground"
            onClick={() => {
              setFilters(projectId, NO_FILTERS);
              search.current?.focus();
            }}
          >
            Clear all
          </Button>
        </>
      )}
      <Announce words={said} />
    </div>
  );
}

const countWords = ({ shown, total }: { shown: number; total: number }) =>
  shown === 0 ? `No tickets match, of ${total}` : `${shown} of ${total} tickets`;

/** A polite live region, always mounted so its first words are read; it speaks once typing pauses. */
function Announce({ words }: { words: string }) {
  const [said, setSaid] = useState(words);
  useEffect(() => {
    const timer = setTimeout(() => setSaid(words), 600);
    return () => clearTimeout(timer);
  }, [words]);
  return (
    <p aria-live="polite" className="sr-only">
      {said}
    </p>
  );
}

/** A value's words: its facet's label for it, or the value itself (a text field's). */
function labelOf(facet: Facet, value: string): string {
  return facet.values.find((v) => v.value === value)?.label ?? value;
}

/** A subject's values, checked when picked; a text field's read from the tickets as it opens. */
function Values(props: {
  projectId: string;
  facet: Facet;
  picked: readonly string[];
  toggle: (value: string) => void;
}) {
  const { projectId, facet, picked, toggle } = props;
  const values = useMemo<readonly FacetValue[]>(() => {
    if (facet.kind !== "text") return facet.values;
    const mine = [...ticketsStore.getState().items.values()].filter(
      (t) => t.projectId === projectId,
    );
    const read = textValues(facet, mine);
    // A picked value no ticket holds any more stays, so it can be unpicked.
    const gone = picked.filter((p) => !read.some((v) => v.value === p));
    return [...gone.map((p) => ({ value: p, label: p })), ...read];
  }, [facet, projectId, picked]);
  return values.map((v) => (
    <DropdownMenuCheckboxItem
      key={v.value}
      checked={picked.includes(v.value)}
      onSelect={(e) => e.preventDefault()}
      onCheckedChange={() => toggle(v.value)}
    >
      <span className="truncate" title={v.label}>
        {v.label}
      </span>
    </DropdownMenuCheckboxItem>
  ));
}
