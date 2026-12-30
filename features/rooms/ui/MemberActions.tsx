// The person's own changes to a room's crew (docs/specs/room-members.md 7):
// Add member (a hired role, a name, its part) and Remove (two steps). The
// room's lead makes the same changes with the same verbs; the log shows each.

import { errorText, openView } from "@dev-hub/core/client";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  Skeleton,
  Spinner,
  Textarea,
} from "@dev-hub/core/ui";
import { useEffect, useState, type FormEvent } from "react";
import type { Room } from "../contract.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { addMember, removeMember, useRoster } from "./data.ts";
import { nameFor } from "./NewRoomView.tsx";

/** Whether the person may change the crew now: the room runs (open or paused). */
export const canChangeCrew = (room: Room) => room.status === "open" || room.status === "paused";

/** Add member: a hired role under a name unique in the room, with its own part. */
export function AddMemberDialog(props: {
  room: Room;
  open: boolean;
  onClose: () => void;
  /** Where focus goes once it closes: what opened it is gone. */
  returnFocus: () => void;
}) {
  const { room, open, onClose, returnFocus } = props;
  const { roles, error: rosterError, retry } = useRoster(open ? room.projectId : undefined);
  const usable = (roles ?? []).filter((r) => r.problems.length === 0);
  const taken = room.members.map((m) => m.name);
  const [role, setRole] = useState("");
  const [name, setName] = useState("");
  const [part, setPart] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // A fresh form each time it opens, on the first usable role.
  useEffect(() => {
    if (!open) return;
    setRole("");
    setName("");
    setNamed(false);
    setPart("");
    setError(undefined);
  }, [open]);
  const picked = usable.find((r) => r.name === role)?.name ?? usable[0]?.name ?? "";
  // The name starts as the role's, once there is one; then it is the person's to edit.
  const [named, setNamed] = useState(false);
  const shownName = named ? name : picked ? nameFor(picked, taken) : "";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    addMember(room, {
      name: shownName.trim(),
      role: picked,
      ...(part.trim() ? { part: part.trim() } : {}),
    }).then(
      () => {
        setBusy(false);
        onClose();
      },
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Add a member</DialogTitle>
            <DialogDescription>
              It starts at once as its own session in this project, in your start mode, with the
              room's goal, its part and the latest messages. The room's lead is told.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="member-role">Role</FieldLabel>
              {roles ? (
                usable.length > 0 ? (
                  <NativeSelect
                    id="member-role"
                    value={picked}
                    onChange={(e) => {
                      setRole(e.target.value);
                      setNamed(false);
                    }}
                  >
                    {usable.map((r) => (
                      <NativeSelectOption key={r.name} value={r.name}>
                        {r.name}
                        {r.description ? ` · ${r.description}` : ""}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    The library has no agents yet. Hire one first, then add it.{" "}
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      className="px-0"
                      onClick={() => {
                        onClose();
                        openView({ kind: "hiring", params: {} }, "center");
                      }}
                    >
                      Open Hirings
                    </Button>
                  </p>
                )
              ) : rosterError ? (
                <p className="text-sm text-status-danger">
                  The roles didn't load: {rosterError}{" "}
                  <Button type="button" variant="link" size="xs" className="px-0" onClick={retry}>
                    Retry
                  </Button>
                </p>
              ) : (
                <Skeleton className="h-9" />
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="member-name">Name in the room</FieldLabel>
              <Input
                id="member-name"
                value={shownName}
                maxLength={40}
                onChange={(e) => {
                  setName(e.target.value);
                  setNamed(true);
                }}
              />
              <FieldDescription>Lowercase letters, digits and dashes.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="member-part">Its part (optional)</FieldLabel>
              <Textarea
                id="member-part"
                value={part}
                className="min-h-20"
                placeholder="The outcome it owns, what to do for it, and whom it reports to."
                onChange={(e) => setPart(e.target.value)}
              />
            </Field>
          </FieldGroup>
          {error && (
            <p role="alert" className="text-sm text-status-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !picked || !shownName.trim()}>
              {busy && <Spinner />}
              Add member
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Remove a member, after the person confirms, with why if they say. */
export function RemoveMemberDialog(props: {
  room: Room;
  name: string | null;
  onClose: () => void;
  /** Where focus goes once it closes: the row that opened it is gone. */
  returnFocus?: () => void;
}) {
  const { room, name, onClose, returnFocus } = props;
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (name !== null) setReason("");
  }, [name]);
  return (
    <ConfirmDialog
      open={name !== null}
      title={`Remove ${name ?? "the member"} from the room?`}
      description="Its session stops and is archived, and it gets no more messages. The crew still opens it, under Left, and its messages stay. You can add the role again under a new name."
      action="Remove"
      run={() => removeMember(room, name!, reason.trim() || undefined)}
      onClose={onClose}
      onCloseAutoFocus={
        returnFocus
          ? (event) => {
              event.preventDefault();
              returnFocus();
            }
          : undefined
      }
    >
      <Field>
        <FieldLabel htmlFor="member-remove-reason">Why (optional)</FieldLabel>
        <Textarea
          id="member-remove-reason"
          value={reason}
          className="min-h-16"
          placeholder="The room's log shows it."
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
    </ConfirmDialog>
  );
}
