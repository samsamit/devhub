// The folder browser for adding a project (LOCAL-66): a dialog fed by
// projects.browse. A breadcrumb and Up move through folders, the list enters
// one (type to filter, arrows to move, Enter to open), and "Choose this
// folder" hands the folder open now back to the add form. Keys: Backspace
// with an empty filter or Alt+Up goes up, Mod+Enter chooses.

import { callVerb } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  Badge,
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Label,
  Skeleton,
  Switch,
} from "@dev-hub/core/ui";
import { ArrowUpIcon, FolderGit2Icon, FolderIcon, HardDriveIcon } from "lucide-react";
import { Fragment, useCallback, useEffect, useState, type KeyboardEvent } from "react";
import type { FolderListing } from "../folders.ts";
import { errorText } from "./load.ts";

type Load =
  | { state: "loading"; listing?: FolderListing }
  | { state: "ready"; listing: FolderListing }
  | { state: "error"; message: string; listing?: FolderListing };

/** Breadcrumbs past this many fold their middle into a menu. */
const CRUMBS_SHOWN = 4;

export function FolderBrowser({
  open,
  onOpenChange,
  start,
  onChoose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where to start: the typed path, else home. A start that can't be listed falls back to home. */
  start?: string;
  onChoose: (path: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex flex-col gap-3 overflow-hidden sm:max-w-xl"
        // Focus the filter, not the first button: typing and arrows work at once.
        onOpenAutoFocus={(event) => {
          const filter = (event.currentTarget as HTMLElement).querySelector("input");
          if (filter) {
            event.preventDefault();
            filter.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>Choose a folder</DialogTitle>
          <DialogDescription>Open folders until you reach the one to add.</DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so each opening starts fresh. */}
        {open && <Browser start={start} onChoose={onChoose} />}
      </DialogContent>
    </Dialog>
  );
}

function Browser({ start, onChoose }: { start?: string; onChoose: (path: string) => void }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [showHidden, setShowHidden] = useState(false);
  const [filter, setFilter] = useState("");
  // The typed start that couldn't be listed, said once above the list.
  const [startFailed, setStartFailed] = useState<string>();
  // undefined: home. Set from `start` once; a start that fails falls back to home.
  const [target, setTarget] = useState<{ path?: string; fallback: boolean }>({
    path: start?.trim() || undefined,
    fallback: Boolean(start?.trim()),
  });

  useEffect(() => {
    let live = true;
    setLoad((was) => ({ state: "loading", listing: "listing" in was ? was.listing : undefined }));
    callVerb<FolderListing>("projects.browse", {
      ...(target.path === undefined ? {} : { path: target.path }),
      showHidden,
    }).then(
      (listing) => {
        if (!live) return;
        setLoad({ state: "ready", listing });
        setFilter("");
      },
      (e: unknown) => {
        if (!live) return;
        if (target.fallback) {
          setStartFailed(errorText(e));
          setTarget({ fallback: false });
        } else
          setLoad((was) => ({
            state: "error",
            message: errorText(e),
            listing: "listing" in was ? was.listing : undefined,
          }));
      },
    );
    return () => {
      live = false;
    };
  }, [target, showHidden]);

  const go = useCallback((path: string) => {
    setStartFailed(undefined);
    setTarget({ path, fallback: false });
  }, []);
  const listing = load.listing;
  const here = listing?.path;
  // A folder dev-hub can't read would be a project its sessions can't use.
  const canChoose =
    load.state === "ready" && here !== undefined && here !== "" && !listing?.unreadable;

  const onKeyDown = (event: KeyboardEvent) => {
    // Keys pressed while a folder loads would act on the one before it.
    if (!listing || load.state === "loading") return;
    const up =
      // Not a held key: holding Backspace to clear the filter mustn't climb on.
      (event.key === "Backspace" &&
        !event.repeat &&
        filter === "" &&
        event.target instanceof HTMLInputElement) ||
      (event.key === "ArrowUp" && event.altKey);
    if (up && listing.parent !== null) {
      event.preventDefault();
      go(listing.parent);
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && canChoose) {
      event.preventDefault();
      onChoose(here);
    }
  };

  return (
    <>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Up one folder"
          title="Up one folder (Alt+↑)"
          disabled={!listing || listing.parent === null}
          onClick={() => listing?.parent != null && go(listing.parent)}
        >
          <ArrowUpIcon />
        </Button>
        <div className="min-w-0 flex-1">
          {listing ? <Crumbs listing={listing} go={go} /> : <Skeleton className="h-5 w-48" />}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Switch id="folder-hidden" checked={showHidden} onCheckedChange={setShowHidden} />
          <Label htmlFor="folder-hidden" className="text-sm font-normal text-muted-foreground">
            Hidden
          </Label>
        </div>
      </div>

      <Command
        // The list is the folder's own; cmdk filters it by the typed text.
        className="min-h-0 rounded-lg border"
        onKeyDown={onKeyDown}
        loop
      >
        <CommandInput
          value={filter}
          onValueChange={setFilter}
          placeholder="Filter folders…"
          aria-label="Filter folders"
          autoFocus
        />
        <CommandList
          className="h-72 max-h-none min-h-0 shrink"
          aria-busy={load.state === "loading"}
        >
          <FolderItems load={load} go={go} />
        </CommandList>
      </Command>

      {startFailed && (
        <p role="status" className="text-sm text-muted-foreground">
          Couldn't open the typed path ({startFailed}), so this starts at your home folder.
        </p>
      )}

      {load.state === "error" && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{load.message}</span>
            <Button variant="outline" size="sm" onClick={() => setTarget((t) => ({ ...t }))}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <DialogFooter className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p
          className="min-w-0 truncate font-mono text-xs text-muted-foreground"
          title={here || undefined}
        >
          {here || (listing ? "Pick a drive" : "")}
        </p>
        <Button disabled={!canChoose} onClick={() => canChoose && onChoose(here)}>
          Choose this folder
        </Button>
      </DialogFooter>
    </>
  );
}

function FolderItems({ load, go }: { load: Load; go: (path: string) => void }) {
  const listing = load.listing;
  if (!listing) {
    return load.state === "loading" ? (
      <div className="flex flex-col gap-1 p-1" aria-label="Loading folders">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
    ) : null;
  }
  if (listing.unreadable) {
    return (
      <p className="px-3 py-6 text-center text-sm text-muted-foreground">
        {listing.unreadable}. Go up, or pick another folder.
      </p>
    );
  }
  const drives = listing.path === "";
  return (
    <>
      <CommandEmpty>
        {listing.folders.length === 0 ? "No folders in here." : "No folder matches."}
      </CommandEmpty>
      {listing.folders.map((folder) => {
        const Icon = drives ? HardDriveIcon : folder.git ? FolderGit2Icon : FolderIcon;
        return (
          <CommandItem
            key={folder.path}
            value={folder.name}
            onSelect={() => go(folder.path)}
            className={folder.hidden ? "text-muted-foreground" : undefined}
          >
            <Icon aria-hidden />
            <span className="min-w-0 flex-1 truncate" title={folder.path}>
              {folder.name}
            </span>
            {folder.git && !drives && (
              <Badge variant="outline" className="shrink-0">
                git
              </Badge>
            )}
            {folder.project && (
              <Badge variant="secondary" className="shrink-0">
                Project
              </Badge>
            )}
          </CommandItem>
        );
      })}
      {listing.truncated && (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          Only the first {listing.folders.length} folders are listed; to reach another, close this
          and type its path.
        </p>
      )}
    </>
  );
}

function Crumbs({ listing, go }: { listing: FolderListing; go: (path: string) => void }) {
  const { crumbs } = listing;
  const folded = crumbs.length > CRUMBS_SHOWN ? crumbs.slice(1, -2) : [];
  const shown = folded.length ? [crumbs[0]!, null, ...crumbs.slice(-2)] : crumbs;
  return (
    <Breadcrumb>
      <BreadcrumbList className="flex-nowrap gap-1 sm:gap-1">
        {shown.map((crumb, i) => (
          <Fragment key={crumb?.path ?? "folded"}>
            {i > 0 && <BreadcrumbSeparator />}
            <BreadcrumbItem className={i === shown.length - 1 ? "min-w-0" : "shrink-0"}>
              {crumb === null ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-xs" aria-label="Folders above">
                      <BreadcrumbEllipsis />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {folded.map((f) => (
                      <DropdownMenuItem key={f.path} onSelect={() => go(f.path)}>
                        {f.name}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : i === shown.length - 1 ? (
                <BreadcrumbPage className="truncate font-medium" title={crumb.path || undefined}>
                  {crumb.name}
                </BreadcrumbPage>
              ) : (
                <Button
                  variant="link"
                  size="xs"
                  className="h-auto max-w-32 truncate px-0 text-muted-foreground"
                  title={crumb.path || undefined}
                  onClick={() => go(crumb.path)}
                >
                  {crumb.name}
                </Button>
              )}
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
