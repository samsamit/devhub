// Shown instead of the shell until this browser is paired (ADR 0006): dev-hub
// takes a call for the person's only from a paired browser, so a session's
// shell can't act as them. The pairing link appears only in the terminal
// dev-hub runs in; this screen can ask for it but never sees it.

import { askForPairingLink, errorText, PAIRED_CHANNEL } from "@dev-hub/core/client";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Spinner,
} from "@dev-hub/core/ui";
import { useEffect, useState } from "react";
import { LogoMark } from "./Logo.tsx";

type Asked =
  | { state: "idle" }
  | { state: "asking" }
  | { state: "shown" }
  | { state: "failed"; error: string };

export function Pairing({
  spent = false,
  ask = askForPairingLink,
  onPaired = () => window.location.reload(),
}: {
  /** The link this tab opened was used already or expired. */
  spent?: boolean;
  ask?: () => Promise<void>;
  /** Another tab paired this browser (they share its key). */
  onPaired?: () => void;
}) {
  const [asked, setAsked] = useState<Asked>({ state: "idle" });

  useEffect(() => {
    const channel = new BroadcastChannel(PAIRED_CHANNEL);
    channel.onmessage = (event) => {
      if (event.data === "paired") onPaired();
    };
    return () => channel.close();
  }, [onPaired]);

  const showLink = async () => {
    setAsked({ state: "asking" });
    try {
      await ask();
      setAsked({ state: "shown" });
    } catch (error) {
      setAsked({ state: "failed", error: errorText(error) });
    }
  };

  return (
    <Empty className="h-svh">
      <EmptyHeader>
        <EmptyMedia>
          <LogoMark className="size-10 [&_svg]:size-6" />
        </EmptyMedia>
        <EmptyTitle>Pair this browser</EmptyTitle>
        <EmptyDescription>
          dev-hub acts only for a browser you paired, so a session's shell can't act as you. The
          pairing link appears only in the terminal where dev-hub runs.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {spent && (
          <p className="text-sm text-status-warning" role="status">
            That pairing link was used already or has expired.
          </p>
        )}
        {asked.state === "shown" ? (
          <p className="text-sm text-muted-foreground" role="status">
            The link is in dev-hub's terminal now. Open it there (⌘-click) to pair this browser.
          </p>
        ) : (
          <Button onClick={() => void showLink()} disabled={asked.state === "asking"}>
            {asked.state === "asking" && <Spinner />}
            Show a pairing link in the terminal
          </Button>
        )}
        {asked.state === "failed" && (
          <p className="text-sm text-status-danger" role="alert">
            {asked.error}
          </p>
        )}
      </EmptyContent>
    </Empty>
  );
}
