// Settings → Providers (docs/specs/providers.md, section 7): auto-switch's
// block on top (docs/specs/auto-switch.md 6), then two columns:
// the providers with their status on the left, one provider's form on the
// right (or a new one's). The form says, as the config folder is typed,
// which providers it shares sessions with. A provider holds no credential:
// the binary field says how a wrapper script carries one. Each row and the
// form read their own provider (D13); every action is a verb (P4).

import { useUnsavedSettings } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertTitle,
  Badge,
  Button,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Skeleton,
  Spinner,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from "@dev-hub/core/ui";
import {
  CopyIcon,
  PlusIcon,
  RefreshCwIcon,
  StarIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { PROVIDER_COLORS, type ProviderColor, type ProviderSummary } from "../providers.ts";
import { errorText } from "./data.ts";
import { AutoSwitchBlock } from "./AutoSwitchBlock.tsx";
import { ColorDot } from "./ProviderNote.tsx";
import { UsageAge, UsageBars } from "./UsageBars.tsx";
import {
  addProvider,
  loadProviders,
  makeDefault,
  removeProvider,
  updateProvider,
  useAllProviders,
  useNow,
  useProvider,
  useProviderIds,
  useProvidersLoad,
} from "./providers-data.ts";
import {
  COLOR_NAME,
  accountText,
  agoText,
  argsText,
  envText,
  folderChangeText,
  ownFolderRefusal,
  parseArgs,
  parseEnv,
  providerLine,
  sessionsLeftText,
  sharingText,
} from "./providers-view.ts";

const NEW = "new";

export function ProvidersSettings() {
  const load = useProvidersLoad();
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-label="Reading the providers">
        <Skeleton className="h-8 w-36" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't read the providers</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={() => void loadProviders()}>
            <RefreshCwIcon />
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return <Providers />;
}

function Providers() {
  const ids = useProviderIds();
  const [picked, setPicked] = useState<string>();
  const chosen = picked === NEW || (picked && ids.includes(picked)) ? picked : ids[0];
  return (
    // Laid out by its own width, not the window's: in Settings the page shares it (T-110).
    <div className="@container flex flex-col gap-4">
      <AutoSwitchBlock />
      <div className="flex flex-col gap-4 @3xl:flex-row @3xl:items-start">
        <div className="flex shrink-0 flex-col gap-2 @3xl:w-56">
          <ul aria-label="Claude providers" className="flex flex-col gap-2">
            {ids.map((id) => (
              <ProviderRow key={id} id={id} chosen={id === chosen} choose={() => setPicked(id)} />
            ))}
          </ul>
          <Button
            variant={chosen === NEW ? "secondary" : "outline"}
            size="sm"
            className="self-start"
            onClick={() => setPicked(NEW)}
          >
            <PlusIcon />
            Add provider
          </Button>
        </div>
        <div className="@container min-w-0 flex-1">
          {chosen === NEW ? (
            <ProviderForm key={NEW} onSaved={setPicked} />
          ) : chosen ? (
            <ProviderDetail key={chosen} id={chosen} onRemoved={() => setPicked(undefined)} />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ProviderRow({ id, chosen, choose }: { id: string; chosen: boolean; choose: () => void }) {
  const provider = useProvider(id);
  const now = useNow();
  if (!provider) return null;
  // A reached limit shows in the row's bars, with its reset; the detail keeps the line.
  const found = providerLine(provider, now);
  const line = found?.limit ? null : found;
  return (
    <li>
      <Button
        variant={chosen ? "secondary" : "ghost"}
        aria-pressed={chosen}
        className="h-auto w-full items-start justify-start gap-2 px-2 py-1.5 text-start font-normal"
        onClick={choose}
      >
        <ColorDot color={provider.color} className="mt-1.5" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-medium" title={provider.name}>
              {provider.name}
            </span>
            {provider.default ? <Badge variant="outline">Default</Badge> : null}
            <UsageAge provider={provider} now={now} />
          </span>
          <span
            className={cn(
              "truncate text-xs",
              line
                ? line.tone === "danger"
                  ? "text-status-danger"
                  : "text-status-warning"
                : "text-muted-foreground",
            )}
          >
            <span title={line ? line.text : accountText(provider)}>
              {line ? line.text : accountText(provider)}
            </span>
          </span>
        </span>
      </Button>
      <UsageBars provider={provider} now={now} className="ps-6 pe-2 pt-1 pb-2" />
    </li>
  );
}

/** One provider: its status, then its form. */
function ProviderDetail({ id, onRemoved }: { id: string; onRemoved: () => void }) {
  const provider = useProvider(id);
  if (!provider) return null;
  return (
    <div className="flex flex-col gap-5">
      <ProviderStatus provider={provider} onRemoved={onRemoved} />
      <ProviderForm provider={provider} />
    </div>
  );
}

function ProviderStatus({
  provider,
  onRemoved,
}: {
  provider: ProviderSummary;
  onRemoved: () => void;
}) {
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const run = (action: Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    action.catch((e: unknown) => setError(errorText(e))).finally(() => setBusy(false));
  };
  const line = providerLine(provider, now);
  return (
    <section aria-label={`${provider.name}'s status`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex min-w-0 items-center gap-2 font-medium">
          <ColorDot color={provider.color} />
          <span className="truncate">{provider.name}</span>
        </h3>
        {provider.default ? <Badge variant="secondary">Default</Badge> : null}
        <div className="ml-auto flex flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            title="Ask claude again (spends nothing)"
            onClick={() => run(loadProviders(true, provider.id))}
          >
            {busy ? <Spinner /> : <RefreshCwIcon />}
            Check again
          </Button>
          {provider.default ? null : (
            <Button variant="outline" size="xs" onClick={() => run(makeDefault(provider.id))}>
              <StarIcon />
              Make default
            </Button>
          )}
          <Button
            variant="outline"
            size="xs"
            disabled={provider.default}
            title={provider.default ? "Make another provider the default first" : undefined}
            onClick={() => setRemoving(true)}
          >
            <Trash2Icon />
            Remove…
          </Button>
        </div>
      </div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-sm @md:grid-cols-2">
        <Fact label="Account">{accountText(provider)}</Fact>
        <Fact label="claude">{provider.version ?? "Not read yet"}</Fact>
        <Fact label="Runs">{provider.path ?? "No claude found"}</Fact>
        <Fact label="Checked">
          {provider.checkedAt ? agoText(provider.checkedAt, now) : "Not yet"}
        </Fact>
        <Fact label="Sessions">{String(provider.sessions)}</Fact>
      </dl>
      {line ? (
        <div
          className={cn(
            "flex items-start gap-1.5 text-sm",
            line.tone === "danger" ? "text-status-danger" : "text-status-warning",
          )}
        >
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="flex min-w-0 flex-col items-start gap-1">
            <span>{line.text}</span>
            {line.command ? <Command text={line.command} /> : null}
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      ) : null}
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        {removing ? (
          <RemoveProvider
            provider={provider}
            close={() => setRemoving(false)}
            onRemoved={onRemoved}
          />
        ) : null}
      </AlertDialog>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex min-w-0 gap-2">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="truncate" title={children}>
        {children}
      </dd>
    </div>
  );
}

/** A terminal command to copy; dev-hub never runs it. */
function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="flex max-w-full items-center gap-1 rounded-md border bg-muted px-2 py-1 text-foreground">
      <code className="min-w-0 font-mono text-xs break-all select-all">{text}</code>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={copied ? "Copied" : "Copy the command"}
        onClick={() =>
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
        }
      >
        <CopyIcon />
      </Button>
    </span>
  );
}

type Draft = {
  name: string;
  color: ProviderColor;
  binary: string;
  directory: string;
  args: string;
  env: string;
};

const draftOf = (p?: ProviderSummary): Draft => ({
  name: p?.name ?? "",
  color: p?.color ?? "info",
  binary: p?.binary ?? "",
  directory: p ? (p.directory === null ? "" : p.folder) : "",
  args: p ? argsText(p.args) : "",
  env: p ? envText(p.env) : "",
});

function ProviderForm({
  provider,
  onSaved,
}: {
  provider?: ProviderSummary;
  onSaved?: (id: string) => void;
}) {
  const all = useAllProviders();
  const [draft, setDraft] = useState(() => draftOf(provider));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ids = { name: useId(), binary: useId(), folder: useId(), args: useId(), env: useId() };
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(provider));
  useUnsavedSettings(dirty);
  const ownFolder = all.find((p) => p.directory === null)?.folder ?? "~/.claude";
  const env = parseEnv(draft.env);
  const ownRefusal = ownFolderRefusal(draft.directory, ownFolder);
  const change = provider ? folderChangeText(provider, draft.directory, all) : null;
  const ready = dirty && draft.name.trim() !== "" && !env.bad && !ownRefusal && !busy;
  const save = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    const settings = {
      name: draft.name.trim(),
      color: draft.color,
      binary: draft.binary.trim() || null,
      directory: draft.directory.trim() || null,
      args: parseArgs(draft.args),
      env: env.env,
    };
    (provider ? updateProvider(provider.id, settings) : addProvider(settings)).then(
      (saved) => {
        setBusy(false);
        setDraft(draftOf(saved));
        onSaved?.(saved.id);
      },
      (e: unknown) => {
        setBusy(false);
        setError(errorText(e));
      },
    );
  };
  return (
    <form
      aria-label={provider ? `${provider.name}'s settings` : "New provider"}
      className="flex flex-col gap-4"
      onSubmit={save}
    >
      {provider ? null : (
        <p className="text-sm text-muted-foreground">
          A provider is one way to run <code className="font-mono">claude</code>: sign it in
          yourself in a terminal, then add it here. dev-hub keeps no credential.
        </p>
      )}
      <FieldGroup>
        <div className="flex flex-col gap-4 @md:flex-row">
          <Field className="@md:flex-1">
            <FieldLabel htmlFor={ids.name}>Name</FieldLabel>
            <Input
              id={ids.name}
              placeholder="Work"
              value={draft.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <Field className="@md:w-auto">
            <FieldLabel>Colour</FieldLabel>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={draft.color}
              onValueChange={(v) => v && set({ color: v as ProviderColor })}
              aria-label="Colour"
            >
              {PROVIDER_COLORS.map((c) => (
                <ToggleGroupItem key={c} value={c} aria-label={COLOR_NAME[c]} title={COLOR_NAME[c]}>
                  <ColorDot color={c} className="size-2.5" />
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
        </div>
        <Field>
          <FieldLabel htmlFor={ids.binary}>Binary</FieldLabel>
          <Input
            id={ids.binary}
            className="font-mono"
            spellCheck={false}
            placeholder="claude"
            value={draft.binary}
            onChange={(e) => set({ binary: e.target.value })}
          />
          <FieldDescription>
            Empty runs your <code className="font-mono">claude</code>. To use a token, name a
            wrapper script that exports it (e.g. from your keychain) and ends with{" "}
            <code className="font-mono">exec claude "$@"</code>.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={ids.folder}>Config folder</FieldLabel>
          <Input
            id={ids.folder}
            className="font-mono"
            spellCheck={false}
            placeholder="Claude's own folder"
            value={draft.directory}
            onChange={(e) => set({ directory: e.target.value })}
          />
          {ownRefusal ? (
            <p role="alert" className="text-sm text-status-danger">
              {ownRefusal}
            </p>
          ) : (
            <FieldDescription>
              {sharingText(draft.directory, provider?.id, all, ownFolder)}
            </FieldDescription>
          )}
          {change ? (
            <p role="status" className="text-sm text-status-warning">
              {change}
            </p>
          ) : null}
        </Field>
        <Field>
          <FieldLabel htmlFor={ids.args}>Launch arguments</FieldLabel>
          <Input
            id={ids.args}
            className="font-mono"
            spellCheck={false}
            placeholder="--flag value"
            value={draft.args}
            onChange={(e) => set({ args: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={ids.env}>Environment</FieldLabel>
          <Textarea
            id={ids.env}
            className="min-h-16 font-mono text-xs"
            spellCheck={false}
            placeholder="NAME=value"
            value={draft.env}
            onChange={(e) => set({ env: e.target.value })}
          />
          <FieldDescription>
            One <code className="font-mono">NAME=value</code> per line, nothing secret: tokens and
            keys belong in a wrapper script.
          </FieldDescription>
          {env.bad ? (
            <p role="alert" className="text-sm text-status-danger">
              {env.bad}
            </p>
          ) : null}
        </Field>
      </FieldGroup>
      {error ? (
        <p role="alert" className="text-sm break-words text-status-danger">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!ready}>
          {busy ? <Spinner /> : null}
          {provider ? "Save" : "Add provider"}
        </Button>
        {provider && dirty ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setDraft(draftOf(provider))}
          >
            Discard
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function RemoveProvider({
  provider,
  close,
  onRemoved,
}: {
  provider: ProviderSummary;
  close: () => void;
  onRemoved: () => void;
}) {
  const all = useAllProviders();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const sessions = sessionsLeftText(provider, all);
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Remove “{provider.name}”?</AlertDialogTitle>
        <AlertDialogDescription>
          dev-hub forgets it. Its binary, folder and sign-in stay as they are.
          {sessions ? ` ${sessions}` : ""}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {error ? (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      ) : null}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
        <AlertDialogAction
          variant="destructive"
          disabled={busy}
          onClick={(event) => {
            event.preventDefault();
            setBusy(true);
            removeProvider(provider.id).then(
              () => {
                close();
                onRemoved();
              },
              (e: unknown) => {
                setBusy(false);
                setError(errorText(e));
              },
            );
          }}
        >
          Remove provider
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
