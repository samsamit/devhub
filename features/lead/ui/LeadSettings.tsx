// The lead's page in Settings: which projects it sees, its wakes, its notes,
// and the way to the page on what it is made of. `item` names a section
// ("projects", "wakes", "notes") to scroll to, for the commands and buttons
// that used to open those as views.

import {
  callVerb,
  closeSettings,
  errorText,
  openAgentMakeup,
  type SettingsPageProps,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
} from "@dev-hub/core/ui";
import { BellOffIcon, InboxIcon, ScanSearchIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PAUSE_CHOICES, useLeadSession, useLeadWakeLoad, wakeNotice } from "./data.ts";
import { LeadNotes } from "./LeadNotes.tsx";
import { LeadProjects } from "./LeadProjects.tsx";

/** How long the page keeps a section asked for in view while the sections above it load. */
const SETTLE_MS = 1500;

export function LeadSettings({ item }: SettingsPageProps) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const page = root.current;
    const target = item && page?.querySelector(`[data-lead-section="${CSS.escape(item)}"]`);
    if (!page || !target) return;
    const show = () => target.scrollIntoView?.({ block: "start" });
    show();
    // Sections above it grow as they load: keep it in view until they settle.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(show);
    observer.observe(page);
    const timer = setTimeout(() => observer.disconnect(), SETTLE_MS);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [item]);

  return (
    <div ref={root} className="flex flex-col gap-8">
      <Section
        id="projects"
        title="Projects it sees"
        line="The lead reaches only the projects ticked here: it can read them and start sessions in them. A change applies to its next step."
      >
        <LeadProjects />
      </Section>
      <Section
        id="wakes"
        title="Wakes"
        line="A wake is one turn dev-hub sends the lead when sessions it started finish, ask you or fail."
      >
        <LeadWakes />
      </Section>
      <Section
        id="notes"
        title="Notes"
        line="What the lead keeps across chats about how it works with you: your preferences, conventions and open items that apply everywhere. It writes them as things happen, and every new chat starts with them. A chat already running picks up an edit when it next starts. What is about one project goes in that project's settings, under Lead notes."
      >
        <LeadNotes />
      </Section>
      <Section
        id="makeup"
        title="Prompt and tools"
        line="What the lead is made of: its system prompt in parts, the tools it gets now, its model. Its tool switches are on the Agents page."
      >
        {/* In a wrapper so the button keeps its own width. */}
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              // Beside the chat, with Settings out of its way.
              openAgentMakeup("lead", "right");
              closeSettings();
            }}
          >
            <ScanSearchIcon />
            See its prompt and tools
          </Button>
        </div>
      </Section>
    </div>
  );
}

function Section({
  id,
  title,
  line,
  children,
}: {
  id: string;
  title: string;
  line: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={`lead-settings-${id}`}
      data-lead-section={id}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <h4 id={`lead-settings-${id}`} className="text-sm font-medium">
          {title}
        </h4>
        <p className="text-sm text-muted-foreground">{line}</p>
      </div>
      {children}
    </section>
  );
}

/** Whether wakes are on and when they pause; a pause or held reports show here too, with their way out. */
function LeadWakes() {
  const { wake, error: loadError, retry } = useLeadWakeLoad();
  const lead = useLeadSession();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!wake && loadError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load the wakes</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{loadError}</span>
          <Button variant="outline" size="sm" onClick={retry}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!wake) return <Skeleton className="h-20" aria-label="Loading the wakes" />;

  const change = (verb: string, input: object, failed: string) => {
    setError(undefined);
    setBusy(true);
    callVerb(verb, input)
      .catch((e: unknown) => setError(`${failed}: ${errorText(e)}`))
      .finally(() => setBusy(false));
  };
  const notice = lead?.sessionId ? wakeNotice(lead.status, wake) : null;
  const choices: number[] = (PAUSE_CHOICES as readonly number[]).includes(wake.pauseAfter)
    ? [...PAUSE_CHOICES]
    : [wake.pauseAfter, ...PAUSE_CHOICES];

  return (
    <div className="flex flex-col gap-4">
      <FieldGroup className="gap-5">
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="lead-wake-on">Wake on its sessions' reports</FieldLabel>
            <FieldDescription>
              Off, nothing is collected: the lead learns how its sessions stand when you next write
              to it.
            </FieldDescription>
          </FieldContent>
          <Switch
            id="lead-wake-on"
            checked={wake.on}
            disabled={busy}
            onCheckedChange={(on) => change("lead.setWake", { on }, "Couldn't change the wakes")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="lead-wake-pause">Pause wakes after</FieldLabel>
          <Select
            value={String(wake.pauseAfter)}
            disabled={!wake.on || busy}
            onValueChange={(value) =>
              change(
                "lead.setWakeGuard",
                { pauseAfter: Number(value) },
                "Couldn't change the wakes",
              )
            }
          >
            <SelectTrigger id="lead-wake-pause" className="w-full @md:w-72">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {choices.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n === 0 ? "Never" : `${n} in a row without you`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>
            A guard against a loop: paused, reports collect until you write in the chat or resume.
          </FieldDescription>
        </Field>
      </FieldGroup>
      {notice && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          {notice.action === "Resume" ? (
            <BellOffIcon className="size-4 shrink-0 text-status-waiting" aria-hidden />
          ) : (
            <InboxIcon className="size-4 shrink-0 text-status-danger" aria-hidden />
          )}
          <span className="min-w-0 flex-1 basis-48">
            {notice.text}. <span className="text-muted-foreground">{notice.hint}</span>
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              change(
                "lead.resumeWakes",
                {},
                notice.action === "Resume"
                  ? "Couldn't resume the wakes"
                  : "Couldn't send the reports",
              )
            }
          >
            {notice.action}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
