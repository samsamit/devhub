// A session's model and effort for another feature's view of it (core's
// `controls`, docs/specs/room-one-chat.md 5.6): the composer's own picker on
// the session by its id. It shows what the session runs on now and changes it
// from its next turn.

import { errorText, useItem, type ControlProps, type ItemControl } from "@dev-hub/core/client";
import { useState } from "react";
import { configureSession, sessionsStore, useSessionsList } from "./data.ts";
import { ModelPicker, type ModelChoice } from "./ModelPicker.tsx";
import { canStop, hasOwnQuery } from "./status.tsx";

function SessionModel({ id, whose, onError }: ControlProps) {
  useSessionsList();
  const session = useItem(sessionsStore, id);
  const [error, setError] = useState<string>();
  const report = onError ?? setError;
  if (!session || !hasOwnQuery(session)) return null;
  const change = (patch: Partial<ModelChoice>) => {
    report(undefined);
    configureSession(id, patch).catch((e: unknown) => report(errorText(e)));
  };
  return (
    <>
      <ModelPicker
        projectId={session.projectId}
        model={session.model}
        effort={session.effort}
        whose={whose}
        note={canStop(session.status) ? "Applies from the next turn" : undefined}
        session={session}
        onChange={change}
      />
      {error && (
        <p role="alert" className="order-last basis-full text-xs text-status-danger">
          Not changed: {error}
        </p>
      )}
    </>
  );
}

export const sessionModel: ItemControl = { on: "session", Control: SessionModel };
