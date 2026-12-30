// Project settings → Agents → Hiring candidates (T-108): the agents proposed for this
// project, those waiting first, each opening on the Hirings page, where the
// person decides. The page itself stays out of the sidebar.

import { closeSettings, openView, type ProjectSettingsPartProps } from "@dev-hub/core/client";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
  cn,
} from "@dev-hub/core/ui";
import { ArrowUpRightIcon, UserPlusIcon } from "lucide-react";
import { STATUS } from "./actions.tsx";
import { retryHiring, useCandidates, useHiringLoad } from "./data.ts";

const ORDER = { waiting: 0, hired: 1, declined: 2 } as const;

const open = (params: Record<string, string>) => {
  closeSettings();
  openView({ kind: "hiring", params }, "center");
};

export function ProjectHirings({ project }: ProjectSettingsPartProps) {
  const load = useHiringLoad();
  const candidates = useCandidates()
    .filter((c) => c.projectId === project)
    .sort((a, b) => ORDER[a.status] - ORDER[b.status]);

  if (load.state === "loading" && candidates.length === 0) {
    return <Skeleton className="h-16 w-full" />;
  }
  if (load.state === "error" && candidates.length === 0) {
    return (
      <Alert>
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
  const openAll = (
    <Button size="sm" variant="outline" onClick={() => open({})}>
      Open Hirings
      <ArrowUpRightIcon data-icon="inline-end" aria-hidden />
    </Button>
  );
  if (candidates.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <UserPlusIcon />
          </EmptyMedia>
          <EmptyTitle>No hiring candidates</EmptyTitle>
          <EmptyDescription>
            When the lead proposes an agent for this project, it shows here and waits on the Hirings
            page for you to hire or decline. Ask the lead in its chat to propose one.
          </EmptyDescription>
        </EmptyHeader>
        {openAll}
      </Empty>
    );
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-sm text-muted-foreground">
        Agents proposed for this project. Open one on the Hirings page to hire or decline it.
      </p>
      <ul className="flex w-full flex-col gap-1">
        {candidates.map((c) => {
          const status = STATUS[c.status];
          return (
            <li key={c.id}>
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start gap-2 font-normal"
                onClick={() => open({ id: c.id })}
              >
                <span className="min-w-0 flex-1 truncate text-start" title={c.name}>
                  {c.name}
                </span>
                <Badge
                  variant="outline"
                  className={cn("border-transparent", status.tone, status.soft)}
                >
                  {status.label}
                </Badge>
              </Button>
            </li>
          );
        })}
      </ul>
      {openAll}
    </div>
  );
}
