// Searching sessions from the sidebar: titles and stored message text
// (sessions.search), each hit with its project and the matching snippet.

import { useItem } from "@dev-hub/core/client";
import { Button, Skeleton } from "@dev-hub/core/ui";
import { useEffect, useState } from "react";
import {
  errorText,
  projectNamesStore,
  searchSessions,
  sessionsStore,
  type SearchHit,
} from "./data.ts";
import { openSession, paneOf } from "./section-state.ts";
import { highlightParts, leadIn } from "./sidebar.ts";
import { StatusIcon, statusLabel } from "./status.tsx";

type SearchState =
  | { state: "loading" }
  | { state: "ready"; hits: SearchHit[] }
  | { state: "error"; message: string };

export function SearchResults({ query }: { query: string }) {
  const [result, setResult] = useState<SearchState>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setResult({ state: "loading" });
    const timer = setTimeout(() => {
      searchSessions(query)
        .then((hits) => current && setResult({ state: "ready", hits }))
        .catch((e: unknown) => current && setResult({ state: "error", message: errorText(e) }));
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, attempt]);

  if (result.state === "loading") {
    return (
      <div className="flex flex-col gap-1 px-2" aria-busy="true" aria-label="Searching">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  if (result.state === "error") {
    return (
      <div className="flex flex-col items-start gap-1 px-2">
        <p role="alert" className="text-xs text-destructive">
          Search failed: {result.message}
        </p>
        <Button variant="outline" size="xs" onClick={() => setAttempt((n) => n + 1)}>
          Retry
        </Button>
      </div>
    );
  }
  if (result.hits.length === 0) {
    return <p className="px-2 text-sm text-muted-foreground">No sessions match “{query}”.</p>;
  }
  return (
    <ul className="flex flex-col" aria-label={`Sessions matching ${query}`}>
      {result.hits.map((hit) => (
        <SearchResult key={hit.session.id} hit={hit} query={query} />
      ))}
    </ul>
  );
}

function SearchResult({ hit, query }: { hit: SearchHit; query: string }) {
  // The live copy: the list is loaded, so a session missing from it was deleted.
  const session = useItem(sessionsStore, hit.session.id);
  const project = useItem(projectNamesStore, hit.session.projectId);
  if (!session) return null;
  const { title } = session;
  return (
    <li>
      <Button
        variant="ghost"
        title={`${title}\nAlt-click opens it in the right pane.`}
        onClick={(e) => openSession(session.id, paneOf(e))}
        className="h-auto w-full min-w-0 flex-col items-stretch gap-0.5 px-2 py-1.5 text-start font-normal"
      >
        <span className="flex min-w-0 items-center gap-2">
          <StatusIcon status={session.status} />
          <span className="sr-only">{statusLabel(session.status)}:</span>
          <span className="min-w-0 flex-1 truncate text-sm">
            <Highlighted text={title} query={query} />
          </span>
        </span>
        {hit.snippet ? (
          <span className="truncate ps-5.5 text-xs text-foreground">
            <Highlighted text={leadIn(hit.snippet, query)} query={query} />
          </span>
        ) : null}
        <span className="truncate ps-5.5 text-xs text-muted-foreground">
          {project ? <span title={project.path}>{project.name}</span> : null}
          {session.kind === "subagent" ? " · subagent" : null}
        </span>
      </Button>
    </li>
  );
}

function Highlighted({ text, query }: { text: string; query: string }) {
  return highlightParts(text, query).map((part, i) =>
    part.match ? (
      <mark key={i} className="rounded-sm bg-status-warning-soft text-foreground">
        {part.text}
      </mark>
    ) : (
      <span key={i}>{part.text}</span>
    ),
  );
}
