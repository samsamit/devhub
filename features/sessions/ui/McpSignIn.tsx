// A server row's sign-in (docs/specs/mcp-servers.md 7): the state and actions a row
// shares (`useMcpSignIn`), the Sign in button that sits where Reconnect does, the notes
// under the row (the wait, with a fold for pasting the address from another device, the
// result, the terminal command), and the Sign out confirmation.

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
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
  Spinner,
} from "@dev-hub/core/ui";
import { ExternalLinkIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { safeAuthUrl } from "../mcp/address.ts";
import type { McpServerRow } from "../mcp/rows.ts";
import { cancelSignIn, signInMcp, signOutMcp, submitSignInUrl } from "./mcp-data.ts";
import { loginCommand } from "./mcp-view.ts";

export function useMcpSignIn(server: McpServerRow, providerId: string, projectId: string | null) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** The sign-in page, when the browser blocked the tab: shown as a link instead. */
  const [blocked, setBlocked] = useState<string>();
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await action();
    } catch (error) {
      setProblem(`${server.name}: ${errorText(error)}`);
    }
    setBusy(false);
  };
  return {
    busy,
    problem,
    blocked,
    run,
    signIn() {
      // The tab opens inside the click, which a browser allows; the page goes in once Claude Code
      // has given it. (`noopener` in window.open would hide whether the tab opened.)
      const tab = window.open("about:blank", "_blank");
      if (tab) tab.opener = null;
      setBlocked(undefined);
      void run(async () => {
        try {
          const { authUrl } = await signInMcp(providerId, projectId, server.name);
          const safe = safeAuthUrl(authUrl);
          if (!safe) tab?.close();
          else if (tab) tab.location.href = safe;
          else setBlocked(safe);
        } catch (error) {
          tab?.close();
          throw error;
        }
      });
    },
    signOut: () => run(() => signOutMcp(providerId, projectId, server.name)),
  };
}
export type McpSignInState = ReturnType<typeof useMcpSignIn>;

/** Whether the row offers Sign in in place of Reconnect. */
export const offersSignIn = (server: McpServerRow, available: boolean) =>
  available &&
  server.signIn !== null &&
  server.flow?.state !== "waiting" &&
  (server.status === "needs-auth" || server.flow !== null);

export function SignInButton({
  server,
  state,
  locked,
}: {
  server: McpServerRow;
  state: McpSignInState;
  locked: boolean;
}) {
  const again = server.flow !== null && server.flow.state !== "done";
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={state.busy || locked}
      aria-label={`Sign in to ${server.name}`}
      onClick={() => state.signIn()}
    >
      {state.busy ? <Spinner /> : null}
      {again ? "Sign in again" : "Sign in"}
      <ExternalLinkIcon />
    </Button>
  );
}

export function SignInNotes({
  server,
  state,
  folder,
  signInAvailable,
}: {
  server: McpServerRow;
  state: McpSignInState;
  /** The provider's own config folder; null for Claude's own. */
  folder: string | null;
  signInAvailable: boolean;
}) {
  const [pasted, setPasted] = useState("");
  const flow = server.flow;
  if (server.transport === "claudeai") {
    return server.status === "needs-auth" ? (
      <p className="text-xs text-muted-foreground">Connect it in claude.ai's connector settings.</p>
    ) : null;
  }
  if (!server.signIn) return null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const url = pasted.trim();
    if (!flow || !url) return;
    setPasted("");
    void state.run(() => submitSignInUrl(flow.id, url));
  };
  const alert =
    state.problem ??
    (flow && (flow.state === "failed" || flow.state === "expired") ? flow.reason : null);
  return (
    <>
      {flow?.state === "waiting" ? (
        <div role="status" className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Spinner />
            <span>Finish signing in in the new tab…</span>
            {state.blocked ? (
              <Button variant="link" size="xs" asChild className="h-auto p-0">
                <a href={state.blocked} target="_blank" rel="noopener noreferrer">
                  Open the sign-in page
                </a>
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="xs"
              disabled={state.busy}
              aria-label={`Cancel signing in to ${server.name}`}
              onClick={() => void state.run(() => cancelSignIn(flow.id))}
            >
              Cancel
            </Button>
          </div>
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button variant="link" size="xs" className="h-auto p-0 text-xs">
                Signed in on another device? Paste the address you landed on
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <form className="mt-2 flex gap-2" onSubmit={submit}>
                <Input
                  type="password"
                  autoComplete="off"
                  aria-label={`Address you landed on after signing in to ${server.name}`}
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                />
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  disabled={state.busy || pasted.trim() === ""}
                  aria-label={`Submit the address for ${server.name}`}
                >
                  Submit
                </Button>
              </form>
            </CollapsibleContent>
          </Collapsible>
        </div>
      ) : server.status === "needs-auth" && !signInAvailable ? (
        <p className="text-xs text-muted-foreground">
          Sign in from a terminal:{" "}
          <code className="font-mono break-all">{loginCommand(server.name, folder)}</code>, then
          Refresh.
        </p>
      ) : null}
      {alert ? (
        <p role="alert" className="text-xs break-words text-status-danger">
          {alert}
        </p>
      ) : null}
    </>
  );
}

/** Sign out, confirmed: Claude Code forgets the saved sign-in. */
export function SignOutDialog({
  server,
  state,
  open,
  onOpenChange,
}: {
  server: McpServerRow;
  state: McpSignInState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Sign out of {server.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Claude Code forgets its sign-in, if it holds one; sessions lose its tools until you sign
            in again.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction onClick={() => void state.signOut()}>Sign out</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
