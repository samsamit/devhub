// A sync's problem as the person reads it (docs/specs/branch-sync.md 7): what is in the way, the
// files, what they can do by hand, and the answers. Needs you's card and the settings show it.

import {
  callVerb,
  errorText,
  openSettings,
  projectSettingsItem,
  SETTINGS_PROJECT_SETTINGS,
} from "@dev-hub/core/client";
import { Button, Spinner } from "@dev-hub/core/ui";
import { ArrowUpRightIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { Problem, SyncProject } from "../contract.ts";

export const SYNC_PART = "sync.setting";
export const openSync = (project: string) =>
  openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(project, SYNC_PART));

/** Files listed before "and N more". */
const LISTED = 8;

/**
 * Where each kind is solved: by a session, in the settings, or by the person themselves, who then
 * has it tried again.
 */
const SOLVED: Record<Problem["kind"], "session" | "settings" | "self" | "selfOrSession"> = {
  conflict: "session",
  diverged: "session",
  rewritten: "session",
  failed: "session",
  connection: "settings",
  missing: "settings",
  dirty: "selfOrSession",
  inProgress: "selfOrSession",
  inTheWay: "selfOrSession",
  elsewhere: "selfOrSession",
  signIn: "self",
  unreachable: "self",
};

/** What the person can do about it by hand. */
function byHand(kind: Problem["kind"], { setting }: SyncProject, inSettings: boolean): string {
  const theirs = `${setting.remote}/${setting.branch}`;
  switch (kind) {
    case "dirty":
      return "Commit the changes or put them on a branch, and it syncs by itself.";
    case "inProgress":
      return "Finish or abort it, and it syncs by itself.";
    case "inTheWay":
      return "Move them away, or delete them if you don't need them, and it syncs by itself.";
    case "elsewhere":
      return "Switch that work tree to another branch, and it syncs by itself.";
    case "conflict":
      return `By hand: run git rebase ${theirs} in the project folder and resolve the conflict.`;
    case "diverged":
      return setting.rebase
        ? `By hand: run git rebase ${theirs} in the project folder.`
        : `By hand: run git rebase ${theirs} in the project folder, or switch on "Rebase local commits when that is clean" in the settings.`;
    case "rewritten":
      return `Someone removed commits from ${theirs}. If that is right, drop them here too, or your next push brings them back.`;
    case "connection":
      return inSettings
        ? "Accept the change below if it is right, and it syncs again."
        : "See what changed in the settings, and accept it if it is right.";
    case "missing":
      return inSettings
        ? "Check the remote and the branch below."
        : "Check the remote and the branch in the settings.";
    case "signIn":
      return "Sign in again in a terminal. git fetch in the project folder shows when it works.";
    case "unreachable":
      return "Check your network and the remote's URL.";
    case "failed":
      return "By hand: run git status in the project folder to see what is wrong.";
  }
}

/** Text of the server's, which ends without a full stop. */
const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** A path with its folder cut first, so the file's name stays readable. */
function FileLine({ path }: { path: string }) {
  const cut = path.lastIndexOf("/") + 1;
  return (
    <li className="flex min-w-0 font-mono" title={path}>
      <span className="min-w-0 truncate">{path.slice(0, cut)}</span>
      <span className="max-w-full shrink-0 truncate">{path.slice(cut)}</span>
    </li>
  );
}

export function ProblemBody(props: {
  project: SyncProject;
  problem: Problem;
  inSettings?: boolean;
}) {
  const { project, problem, inSettings = false } = props;
  const { files, count, kind, message, note, session, state } = problem;
  const more = count - Math.min(LISTED, files.length);
  const looked = session && state === "asking" && SOLVED[kind] !== "settings";
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      <p className="break-words">{sentence(message)}</p>
      {files.length > 0 ? (
        <ul aria-label="Files" className="flex min-w-0 flex-col gap-1 text-xs" data-deck-nodrag>
          {files.slice(0, LISTED).map((path) => (
            <FileLine key={path} path={path} />
          ))}
          {more > 0 ? <li className="text-muted-foreground">and {more} more</li> : null}
        </ul>
      ) : null}
      {looked ? (
        <p>A session looked into it, and it still can't sync. Its last message says why.</p>
      ) : null}
      <p className="break-words text-muted-foreground">{byHand(kind, project, inSettings)}</p>
      {note ? <p className="break-words text-muted-foreground">{sentence(note)}</p> : null}
    </div>
  );
}

type Answer = "skip" | "investigate" | "now";

export function ProblemActions(props: {
  problem: Problem;
  /** Shown in the settings: it offers no way there. */
  inSettings?: boolean;
  off?: boolean;
  onAnswering?: (motion: "left" | "right") => void;
  onFailed?: (message: string) => void;
  onOpenSession: (id: string) => void;
}) {
  const { problem, inSettings = false, onAnswering, onFailed, onOpenSession } = props;
  const { projectId, key, kind, session, state } = problem;
  const [busy, setBusy] = useState<Answer>();
  const [said, setSaid] = useState<{ error: boolean; text: string }>();
  const root = useRef<HTMLDivElement>(null);
  /** Where the focus goes after the answer, which put the pressed button out of use. */
  const back = useRef<{ to: HTMLElement | null; around: HTMLElement | null } | null>(null);
  useEffect(() => {
    if (busy || !back.current) return;
    const to = back.current.to ?? root.current;
    back.current = null;
    // Unless the person moved it meanwhile.
    if (to && document.activeElement?.contains(to)) to.focus();
  }, [busy]);
  // The problem itself gone, the focus stays near where it was.
  useEffect(() => () => back.current?.around?.focus(), []);
  const about = useId();
  const say = (error: boolean, text: string) => {
    setSaid({ error, text: sentence(text) });
    onFailed?.(text);
  };
  const answer = async (what: Answer, pressed: HTMLElement) => {
    back.current = {
      to: pressed,
      around: root.current?.closest<HTMLElement>("[data-sync-state]") ?? null,
    };
    setBusy(what);
    setSaid(undefined);
    onAnswering?.(what === "skip" ? "left" : "right");
    try {
      const { project } = await callVerb<{ project: SyncProject }>(
        `sync.${what}`,
        what === "now" ? { projectId } : { projectId, key },
      );
      if (what === "now" && project.problem) {
        const { status } = project;
        say(false, status.state === "blocked" ? "It still can't sync" : status.note);
      }
      // Answered, that button goes.
      if (what !== "now" && back.current) back.current.to = null;
    } catch (error) {
      say(true, errorText(error));
    }
    setBusy(undefined);
  };
  const off = props.off || busy !== undefined;
  const solved = SOLVED[kind];
  const canSkip = state === "asking";
  const canLook = !session && state !== "looking" && solved !== "settings" && solved !== "self";
  const canTry = state !== "looking" && !(inSettings && kind === "connection");
  const main =
    solved === "settings"
      ? "settings"
      : session
        ? "session"
        : solved === "session"
          ? "investigate"
          : "now";
  const look = (what: typeof main) => (what === main ? "default" : "outline");
  const spin = (what: Answer) => (busy === what ? <Spinner data-icon="inline-start" /> : null);
  return (
    <div ref={root} tabIndex={-1} className="flex flex-col gap-2 text-sm outline-none">
      <p role="status" className="break-words empty:-mb-2">
        {said && !said.error ? said.text : null}
      </p>
      {said?.error ? (
        <p role="alert" className="break-words text-status-danger">
          {said.text}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canSkip ? (
          <Button
            variant="outline"
            disabled={off}
            aria-describedby={`${about}-skip`}
            onClick={(e) => void answer("skip", e.currentTarget)}
          >
            {spin("skip")}
            Skip
          </Button>
        ) : null}
        {session ? (
          <Button variant={look("session")} onClick={() => onOpenSession(session)}>
            <ArrowUpRightIcon data-icon="inline-start" />
            Open session
          </Button>
        ) : null}
        {solved === "settings" && !inSettings ? (
          <Button variant={look("settings")} onClick={() => openSync(projectId)}>
            Open settings
          </Button>
        ) : null}
        {canLook ? (
          <Button
            variant={look("investigate")}
            disabled={off}
            aria-describedby={`${about}-look`}
            onClick={(e) => void answer("investigate", e.currentTarget)}
          >
            {spin("investigate")}
            Look into it
          </Button>
        ) : null}
        {canTry ? (
          <Button
            variant={look("now")}
            disabled={off}
            onClick={(e) => void answer("now", e.currentTarget)}
          >
            {spin("now")}
            Try again
          </Button>
        ) : null}
      </div>
      {canLook || canSkip ? (
        <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {canLook ? (
            <p id={`${about}-look`}>
              Look into it starts a session. It asks before it changes anything and never pushes.
            </p>
          ) : null}
          {canSkip ? (
            <p id={`${about}-skip`}>
              Skip it, and you are asked again only when something else is in the way.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
