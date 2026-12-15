// A confirmation for a step that can't be undone (decline, close): it stays
// open until the step is done, or shows why it failed.

import { errorText } from "@dev-hub/core/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Spinner,
} from "@dev-hub/core/ui";
import { useState, type ReactNode } from "react";

export function ConfirmDialog(props: {
  open: boolean;
  title: string;
  description: string;
  action: string;
  run: () => Promise<unknown>;
  onClose: () => void;
  /** Fields between the description and the buttons (e.g. a reason). */
  children?: ReactNode;
  /** Where focus goes once it closes, when the element that opened it is gone. */
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const confirm = () => {
    setBusy(true);
    setError(undefined);
    props.run().then(
      () => {
        setBusy(false);
        props.onClose();
      },
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <AlertDialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <AlertDialogContent onCloseAutoFocus={props.onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>{props.description}</AlertDialogDescription>
        </AlertDialogHeader>
        {props.children}
        {error && (
          <p role="alert" className="text-sm text-status-danger">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(e) => {
              // Stays open until the action is done (or shows why it failed).
              e.preventDefault();
              confirm();
            }}
          >
            {busy && <Spinner />}
            {props.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
