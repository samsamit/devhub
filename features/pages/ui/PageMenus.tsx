// A page's actions on its sidebar row (T-43): one list for the right-click
// menu and the "…" (Open, Open on the right, Show in Finder, …), and the dialogs they open, drawn once in the shell's
// background (not inside the row, whose tree would hear the dialog's keys).

import { callVerb, errorText, observable, openView, useItem } from "@dev-hub/core/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  Spinner,
  type RowAction,
} from "@dev-hub/core/ui";
import {
  LinkIcon,
  PanelRightIcon,
  PencilIcon,
  SquareArrowOutUpRightIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { TITLE_MAX } from "../contract.ts";
import type { PageItem } from "./apply.ts";
import { pagesStore } from "./data.ts";
import { LinkChatDialog } from "./PageChats.tsx";
import { DeletePage } from "./PageView.tsx";
import { revealAction } from "./reveal.ts";
import { PAGE } from "./tree.ts";

type PageDialog =
  | { kind: "rename" | "delete" | "chat"; id: string }
  | { kind: "error"; title: string; message: string };

const dialog = observable<PageDialog | null>(null);
const closeDialog = () => dialog.set(null);

/** The page's own entries, with `others` (other features' entries) before Delete page…. */
export function pageActions(page: PageItem, others: readonly RowAction[]): RowAction[] {
  const view = { kind: PAGE, params: { projectId: page.projectId, id: page.id } };
  return [
    {
      type: "item",
      label: "Open",
      icon: SquareArrowOutUpRightIcon,
      onSelect: () => openView(view, "center"),
    },
    {
      type: "item",
      label: "Open on the right",
      icon: PanelRightIcon,
      onSelect: () => openView(view, "right"),
    },
    revealAction(page, (message) =>
      dialog.set({ kind: "error", title: "The page's file couldn't be shown", message }),
    ),
    { type: "separator" },
    {
      type: "item",
      label: "Rename…",
      icon: PencilIcon,
      afterClose: true,
      onSelect: () => dialog.set({ kind: "rename", id: page.id }),
    },
    {
      type: "item",
      label: "Link to a chat…",
      icon: LinkIcon,
      afterClose: true,
      onSelect: () => dialog.set({ kind: "chat", id: page.id }),
    },
    ...others,
    { type: "separator" },
    {
      type: "item",
      label: "Delete page…",
      icon: Trash2Icon,
      destructive: true,
      afterClose: true,
      onSelect: () => dialog.set({ kind: "delete", id: page.id }),
    },
  ];
}

/** The dialogs the rows' menus open; in the feature's `background`. */
export function PageMenuDialogs() {
  const open = useSyncExternalStore(dialog.subscribe, dialog.get);
  const page = useItem(pagesStore, open && open.kind !== "error" ? open.id : "");
  // Switched off, the feature's UI goes: no dialog comes back when it is switched on.
  useEffect(() => () => dialog.set(null), []);
  if (open?.kind === "error") {
    return (
      <AlertDialog open onOpenChange={(o) => !o && closeDialog()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{open.title}</AlertDialogTitle>
            <AlertDialogDescription>{open.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction>OK</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  // The page went (deleted elsewhere): its dialog goes with it.
  if (!open || !page) return null;
  const onOpenChange = (o: boolean) => !o && closeDialog();
  switch (open.kind) {
    case "rename":
      return <RenamePage key={page.id} page={page} />;
    case "delete":
      return <DeletePage page={page} open onOpenChange={onOpenChange} />;
    case "chat":
      return (
        <LinkChatDialog
          page={page}
          open
          onOpenChange={onOpenChange}
          onError={(message) =>
            message !== null &&
            dialog.set({ kind: "error", title: "The link didn't change", message })
          }
        />
      );
  }
}

function RenamePage({ page }: { page: PageItem }) {
  const [title, setTitle] = useState(page.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next = title.trim();
    if (!next || next === page.title) return closeDialog();
    setBusy(true);
    setError(undefined);
    callVerb("pages.update", { projectId: page.projectId, id: page.id, title: next }).then(
      () => closeDialog(),
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <Dialog open onOpenChange={(o) => !o && closeDialog()}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Rename the page</DialogTitle>
            <DialogDescription>
              Its title in the sidebar and on its tab. The page itself stays as it is.
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="pages-rename">Title</FieldLabel>
            <Input
              id="pages-rename"
              autoFocus
              maxLength={TITLE_MAX}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          {error && (
            <p role="alert" className="text-sm text-status-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeDialog}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !title.trim()}>
              {busy && <Spinner />}
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
