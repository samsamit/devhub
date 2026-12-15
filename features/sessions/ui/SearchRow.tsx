// The search field, first in the sidebar's top area, with its results right
// under it (SessionSearch.tsx) while it holds a query; the tree stays in place
// below. The results take at most 20rem of the panel's height and scroll on their
// own. "/" puts focus in the field; Escape empties it.

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  Shortcut,
} from "@dev-hub/core/ui";
import { SearchIcon, XIcon } from "lucide-react";
import { useId } from "react";
import { useSessionsList } from "./data.ts";
import { searchQuery, useValue } from "./section-state.ts";
import { SearchResults } from "./SessionSearch.tsx";

export const SEARCH_SHORTCUT = "/";

export function SearchRow() {
  const query = useValue(searchQuery);
  const trimmed = query.trim();
  const results = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <InputGroup className="h-7 min-w-0">
        {/* 4px in, so the icon sits in the sidebar rows' icon column. */}
        <InputGroupAddon className="pl-1">
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          type="text"
          aria-label="Search sessions"
          aria-keyshortcuts={SEARCH_SHORTCUT}
          aria-controls={trimmed ? results : undefined}
          data-sessions-search
          placeholder="Search sessions"
          value={query}
          onChange={(e) => searchQuery.set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") searchQuery.set("");
          }}
        />
        <InputGroupAddon align="inline-end">
          {query ? (
            <InputGroupButton
              size="icon-xs"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => searchQuery.set("")}
            >
              <XIcon />
            </InputGroupButton>
          ) : (
            // The key that brings focus here, while there is room for it.
            <Shortcut keys={SEARCH_SHORTCUT} />
          )}
        </InputGroupAddon>
      </InputGroup>
      {trimmed ? <Results id={results} query={trimmed} /> : null}
    </div>
  );
}

function Results({ id, query }: { id: string; query: string }) {
  // The hits are drawn from the live list, so keep it loaded while they show.
  useSessionsList();
  return (
    <div
      id={id}
      data-search-results
      className="relative -mx-2 max-h-80 scroll-fade-y overflow-y-auto border-b px-2 pb-2"
    >
      <SearchResults query={query} />
    </div>
  );
}
