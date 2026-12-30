// The `hiring` view, the Hirings page: every candidate, grouped waiting, hired
// and declined, and the one selected. A waiting candidate shows why it was
// proposed, where it would go (the person picks), the fields it asks for
// (each the person may drop), and its file, editable, or for a change to an
// agent already hired, a diff against that agent's file. Hire and Decline are
// the person's verbs. The hire names the revision and the current file shown
// here, so a revision that arrives meanwhile is never hired unseen. Its header,
// and each waiting candidate, open the chat with the recruiter (T-54). The
// Hired group starts collapsed and keeps the person's toggle (T-108).

import { errorText, openView, useTreeExpanded, type PaneId } from "@dev-hub/core/client";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  DiffView,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Field,
  FieldDescription,
  FieldLabel,
  MarkdownViewer,
  NativeSelect,
  NativeSelectOption,
  Skeleton,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
} from "@dev-hub/core/ui";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { asksOf, parseAgent } from "../candidate.ts";
import type { Candidate, Destination } from "../contract.ts";
import { DeclineDialog, destinationLabel, STATUS } from "./actions.tsx";
import { ChatButton } from "./RecruiterChat.tsx";
import { Notes, RequestLine, Revisions } from "./Record.tsx";
import {
  DESTINATIONS,
  getCandidate,
  hireCandidate,
  retryHiring,
  useCandidate,
  useCandidates,
  useHiringLoad,
  useProjectNames,
  type Current,
} from "./data.ts";

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const GROUPS: { status: Candidate["status"]; title: string }[] = [
  { status: "waiting", title: "Waiting" },
  { status: "hired", title: "Hired" },
  { status: "declined", title: "Declined" },
];

/** The remembered open state of the Hired group (core's expansion store, per browser). */
export const HIRED_SECTION = "hiring.hired";

export function HiringView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const load = useHiringLoad();
  const candidates = useCandidates();
  const projects = useProjectNames();
  const waitingCount = candidates.filter((c) => c.status === "waiting").length;
  const selectedId =
    params.id ?? (candidates.find((c) => c.status === "waiting") ?? candidates[0])?.id ?? "";
  const select = (id: string) => openView({ kind: "hiring", params: { id } }, pane);

  if (load.state === "loading" && candidates.length === 0) {
    return <Skeleton className="m-4 h-24" />;
  }
  if (load.state === "error" && candidates.length === 0) {
    return (
      <Alert className="m-4 w-auto">
        <AlertTitle>Hirings didn't load</AlertTitle>
        <AlertDescription>{load.message}</AlertDescription>
        <AlertAction>
          <Button size="sm" variant="outline" onClick={retryHiring}>
            Retry
          </Button>
        </AlertAction>
      </Alert>
    );
  }
  if (candidates.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No candidates yet</EmptyTitle>
          <EmptyDescription>
            When the lead proposes an agent for the team, it waits here for you to hire or decline
            it. Ask the lead in its chat to propose one.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <div className="@container flex size-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
          {waitingCount === 0 ? "None waiting" : `${waitingCount} waiting for you`}
        </h2>
        <ChatButton
          candidate={null}
          pane={pane}
          size="xs"
          variant="outline"
          label="Chat with recruiter"
          title="About every candidate and brief"
        />
      </header>
      <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
        <nav
          aria-label="Candidates"
          className="flex max-h-56 shrink-0 flex-col gap-3 overflow-y-auto border-b border-border p-2 @2xl:max-h-none @2xl:w-64 @2xl:border-r @2xl:border-b-0"
        >
          {GROUPS.map(({ status, title }) => {
            const group = candidates.filter((c) => c.status === status);
            if (group.length === 0) return null;
            const rows = (list: Candidate[]) =>
              list.map((c) => (
                <CandidateRow
                  key={c.id}
                  candidate={c}
                  project={projects.get(c.projectId)}
                  selected={c.id === selectedId}
                  onSelect={() => select(c.id)}
                />
              ));
            if (status === "hired") {
              return <HiredGroup key={status} group={group} selectedId={selectedId} rows={rows} />;
            }
            return (
              <section key={status} className="flex flex-col gap-0.5">
                <h3 className="px-2 text-xs font-medium text-muted-foreground">
                  {title} · {group.length}
                </h3>
                {rows(group)}
              </section>
            );
          })}
        </nav>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          {selectedId ? (
            <Detail key={selectedId} id={selectedId} project={projects} pane={pane} />
          ) : null}
        </div>
      </div>
    </div>
  );
}

// Hired grows with every hire and is rarely looked at: closed until the person
// opens it, but the candidate on screen keeps its row so the list shows where it is.
function HiredGroup({
  group,
  selectedId,
  rows,
}: {
  group: Candidate[];
  selectedId: string;
  rows: (list: Candidate[]) => ReactNode;
}) {
  const [open, setOpen] = useTreeExpanded(HIRED_SECTION, false);
  // A plain toggle, not a Collapsible: the selected row shows even while closed.
  return (
    <section className="flex flex-col gap-0.5">
      <h3>
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={open}
          aria-controls="hiring-hired-rows"
          onClick={() => setOpen(!open)}
          className="group w-full justify-start gap-1 px-2 text-xs font-medium text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted"
        >
          Hired · {group.length}
          <ChevronRightIcon className="transition-transform group-aria-expanded:rotate-90" />
        </Button>
      </h3>
      <div id="hiring-hired-rows" className="flex flex-col gap-0.5">
        {rows(open ? group : group.filter((c) => c.id === selectedId))}
      </div>
    </section>
  );
}

function CandidateRow({
  candidate: c,
  project,
  selected,
  onSelect,
}: {
  candidate: Candidate;
  project: string | undefined;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-current={selected ? "true" : undefined}
      className={cn(
        "h-auto w-full flex-col items-start gap-0 px-2 py-1.5 text-start font-normal",
        selected && "bg-accent",
      )}
      onClick={onSelect}
    >
      <span className="w-full truncate text-sm" title={c.name}>
        {c.name}
      </span>
      <span className="w-full truncate text-xs text-muted-foreground" title={project}>
        {project ?? "A removed project"}
        {c.asks.length > 0 ? ` · asks for ${c.asks.length}` : ""}
      </span>
    </Button>
  );
}

function Detail({ id, project, pane }: { id: string; project: Map<string, string>; pane: PaneId }) {
  const candidate = useCandidate(id);
  if (!candidate) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No such candidate</EmptyTitle>
          <EmptyDescription>It may belong to a project that was removed.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const status = STATUS[candidate.status];
  return (
    <div className="flex flex-col gap-4 p-4">
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-base font-medium" title={candidate.name}>
            {candidate.name}
          </h2>
          <Badge variant="outline" className={cn("border-transparent", status.tone, status.soft)}>
            {status.label}
          </Badge>
          {candidate.status === "waiting" && (
            <ChatButton candidate={candidate} pane={pane} size="xs" variant="outline" />
          )}
        </div>
        {candidate.description && <p className="text-sm">{candidate.description}</p>}
        <p className="text-xs text-muted-foreground">
          {candidate.proposedBy === "agent" ? "Proposed by an agent" : "Proposed by you"} for{" "}
          {project.get(candidate.projectId) ?? "a removed project"}, {dateTime(candidate.createdAt)}
          {candidate.revision > 1 ? ` · revision ${candidate.revision}` : ""}
        </p>
        <RequestLine requestId={candidate.requestId} />
      </header>
      <section className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">Why</h3>
        <p className="text-sm whitespace-pre-wrap">{candidate.reason}</p>
      </section>
      {candidate.status === "waiting" ? (
        <Review candidate={candidate} />
      ) : (
        <Decided candidate={candidate} />
      )}
      <Revisions candidate={candidate} />
      <Notes candidate={candidate} />
    </div>
  );
}

function Decided({ candidate }: { candidate: Candidate }) {
  return (
    <>
      {candidate.status === "hired" ? (
        <p className="text-sm">
          Hired as <span className="font-mono">{candidate.hiredAs}</span> into{" "}
          {destinationLabel(candidate.to)}
          {candidate.decidedAt ? `, ${dateTime(candidate.decidedAt)}` : ""}.
        </p>
      ) : (
        <p className="text-sm">
          Declined{candidate.decidedAt ? ` ${dateTime(candidate.decidedAt)}` : ""}
          {candidate.declineReason ? `: ${candidate.declineReason}` : ", without a reason."}
        </p>
      )}
      <MarkdownViewer source={candidate.content} label={`${candidate.name}'s file`} />
    </>
  );
}

function Review({ candidate }: { candidate: Candidate }) {
  // What the person reviews: the revision and the file as they first saw them here.
  const [seen, setSeen] = useState(candidate);
  const [draft, setDraft] = useState(candidate.content);
  const [to, setTo] = useState<Destination>(candidate.to);
  const [drop, setDrop] = useState<string[]>([]);
  const [current, setCurrent] = useState<Current | undefined>();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [declining, setDeclining] = useState(false);
  const revised = candidate.revision !== seen.revision;

  const { projectId, id } = seen;
  useEffect(() => {
    let live = true;
    setCurrent(undefined);
    getCandidate({ projectId, id }, to).then(
      (got) => {
        if (!live) return;
        setCurrent(got.current);
        setProblem(got.problem);
      },
      (e: unknown) => live && setProblem(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId, id, to]);

  const showRevision = () => {
    setSeen(candidate);
    setDraft(candidate.content);
    setDrop([]);
  };
  const hire = () => {
    setBusy(true);
    setError(undefined);
    hireCandidate(seen, {
      to,
      ...(draft !== seen.content ? { content: draft } : {}),
      ...(drop.length > 0 ? { drop } : {}),
      ...(current ? { replacing: current.content } : {}),
    }).then(
      () => setBusy(false),
      (e: unknown) => {
        setBusy(false);
        setError(errorText(e));
      },
    );
  };
  const destination = DESTINATIONS.find((d) => d.value === to)!;
  // What the file asks for as it stands now, the person's edits included.
  const parsed = parseAgent(draft);
  const asks = "problem" in parsed ? seen.asks : asksOf(parsed.frontmatter);

  return (
    <>
      {revised && (
        <Alert className="w-auto">
          <AlertTitle>The proposer revised it</AlertTitle>
          <AlertDescription>
            You are looking at revision {seen.revision}; revision {candidate.revision} is waiting.
            Hire takes only what you've seen.
          </AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={showRevision}>
              Show revision {candidate.revision}
            </Button>
          </AlertAction>
        </Alert>
      )}
      <Field className="max-w-md">
        <FieldLabel htmlFor="hiring-destination">Hire to</FieldLabel>
        <NativeSelect
          id="hiring-destination"
          value={to}
          onChange={(e) => setTo(e.target.value as Destination)}
        >
          {DESTINATIONS.map((d) => (
            <NativeSelectOption key={d.value} value={d.value}>
              {d.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription>{destination.detail} Never into a .claude folder.</FieldDescription>
      </Field>
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">What it asks for</h3>
        {asks.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing beyond a name, a description, a model and an effort.
          </p>
        ) : (
          <>
            <p className="text-sm text-status-warning">
              These widen what agents may do; only you grant them. Untick any to leave it out.
            </p>
            <ul className="flex flex-col gap-2">
              {asks.map((a) => {
                const kept = !drop.includes(a.field);
                const box = `hiring-ask-${a.field}`;
                return (
                  <li
                    key={a.field}
                    className="flex items-start gap-2 rounded-md border border-border p-2"
                  >
                    <Checkbox
                      id={box}
                      checked={kept}
                      onCheckedChange={(on) =>
                        setDrop((d) => (on ? d.filter((f) => f !== a.field) : [...d, a.field]))
                      }
                    />
                    <label htmlFor={box} className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
                      <span>
                        <span className="font-mono">{a.field}</span>
                        {kept ? "" : " · left out"}
                      </span>
                      {/* The grant whole, as the Hire dialog shows it: no part hidden. */}
                      <span className="font-mono text-xs wrap-anywhere text-muted-foreground">
                        {a.value}
                      </span>
                      {a.note && <span className="text-xs text-muted-foreground">{a.note}</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">
          {current ? `A change to ${seen.hiresAs.split(":")[0]}:${seen.name}` : "The agent file"}
        </h3>
        {current === undefined && !problem ? (
          <Skeleton className="h-24" />
        ) : current ? (
          <Tabs defaultValue="change">
            <TabsList>
              <TabsTrigger value="change">Change</TabsTrigger>
              <TabsTrigger value="file">File</TabsTrigger>
            </TabsList>
            <TabsContent value="change">
              <DiffView oldText={current.content} newText={draft} title={current.path} size="sm" />
            </TabsContent>
            <TabsContent value="file">
              <MarkdownViewer
                source={draft}
                label={`${seen.name}'s file`}
                onSourceChange={setDraft}
                defaultMode="preview"
              />
            </TabsContent>
          </Tabs>
        ) : (
          <MarkdownViewer
            source={draft}
            label={`${seen.name}'s file`}
            onSourceChange={setDraft}
            defaultMode="preview"
          />
        )}
        {draft !== seen.content && (
          <Button
            variant="link"
            size="xs"
            className="self-start px-0"
            onClick={() => setDraft(seen.content)}
          >
            Undo your edits
          </Button>
        )}
        {problem && <p className="text-sm text-status-danger">{problem}</p>}
      </section>
      {error && <p className="text-sm text-status-danger">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || current === undefined || !!problem} onClick={hire}>
          {busy && <Spinner />}
          {current ? "Hire the change" : "Hire"}
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => setDeclining(true)}>
          Decline
        </Button>
      </div>
      <DeclineDialog candidate={seen} open={declining} onClose={() => setDeclining(false)} />
    </>
  );
}
