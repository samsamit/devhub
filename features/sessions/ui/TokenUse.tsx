// A session's token use (T-102): its estimated cost in the session's header,
// and behind it tokens and cost by kind, its size at the first call and its
// rewrites after an expired cache (sessions.tokenUse). Read when opened, and
// again when the cost changes while it is open.

import { callVerb, errorText } from "@dev-hub/core/client";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@dev-hub/core/ui";
import { useEffect, useState } from "react";
import type { SessionSummary } from "../chat.ts";
import type { TokenUse } from "../token-use.ts";
import { formatUsd, KIND_LABELS } from "./token-format.ts";
import { formatTokens } from "../usage.ts";

export function TokenUseButton({ session }: { session: SessionSummary }) {
  const [open, setOpen] = useState(false);
  const cost = session.estimatedCostUsd ?? null;
  if (cost === null) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="-my-1 text-muted-foreground tabular-nums"
          aria-label={`Estimated cost ${formatUsd(cost)}: tokens and cost`}
          title="Tokens and estimated cost"
        >
          ~{formatUsd(cost)}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="max-h-(--radix-popover-content-available-height) w-80 max-w-(--radix-popover-content-available-width) overflow-y-auto"
      >
        {open ? <TokenUseDetails id={session.id} cost={cost} /> : null}
      </PopoverContent>
    </Popover>
  );
}

type Load =
  | { state: "loading" }
  | { state: "ready"; use: TokenUse }
  | { state: "error"; message: string };

function TokenUseDetails({ id, cost }: { id: string; cost: number }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    callVerb<{ use: TokenUse }>("sessions.tokenUse", { id })
      .then(({ use }) => live && setLoad({ state: "ready", use }))
      .catch((e: unknown) => live && setLoad({ state: "error", message: errorText(e) }));
    return () => {
      live = false;
    };
  }, [id, cost, attempt]);
  return (
    <div className="flex flex-col gap-3">
      <PopoverHeader>
        <PopoverTitle>Tokens and cost</PopoverTitle>
        <PopoverDescription>
          Estimates at API list price: on a subscription they show proportions, not a bill.
        </PopoverDescription>
      </PopoverHeader>
      {load.state === "loading" ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      ) : load.state === "error" ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm text-destructive">
            Couldn't read its token use: {load.message}
          </p>
          <Button size="xs" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : (
        <TokenUseFigures use={load.use} />
      )}
    </div>
  );
}

function TokenUseFigures({ use }: { use: TokenUse }) {
  const rewrites = use.expiredRewrites;
  return (
    <>
      <Table className="text-xs">
        <TableHeader>
          <TableRow>
            <TableHead className="h-7">Kind</TableHead>
            <TableHead className="h-7 text-right">Tokens</TableHead>
            <TableHead className="h-7 text-right">Cost</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {KIND_LABELS.map(([kind, label]) => (
            <TableRow key={kind}>
              <TableCell className="py-1">{label}</TableCell>
              <TableCell className="py-1 text-right tabular-nums">
                {formatTokens(use.kinds[kind].tokens)}
              </TableCell>
              <TableCell className="py-1 text-right tabular-nums">
                {formatUsd(use.kinds[kind].costUsd)}
              </TableCell>
            </TableRow>
          ))}
          <TableRow className="font-medium">
            <TableCell className="py-1">Total</TableCell>
            <TableCell className="py-1 text-right tabular-nums">
              {formatTokens(KIND_LABELS.reduce((sum, [kind]) => sum + use.kinds[kind].tokens, 0))}
            </TableCell>
            <TableCell className="py-1 text-right tabular-nums">{formatUsd(use.costUsd)}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <dl className="flex flex-col gap-1 text-xs">
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">First call</dt>
          <dd className="tabular-nums">
            {use.firstCallTokens === null
              ? "Not known"
              : `${formatTokens(use.firstCallTokens)} tokens`}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Rewrites after an expired cache</dt>
          <dd className="text-right tabular-nums">
            {rewrites.count === 0
              ? "None"
              : `${rewrites.count} · ${formatTokens(rewrites.tokens)} · ${formatUsd(rewrites.costUsd)}`}
          </dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">
        Includes compaction and subagents. The first call is its size when it started; a rewrite
        writes its whole context to the cache again after it sat idle past the cache's life.
      </p>
    </>
  );
}
