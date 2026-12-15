// The `harness.settings` view: the Claude Code settings in force in a
// project, laid out by what people come to ask rather than by how the files
// store them (settings-words.ts). A summary on top says which model and
// permission mode sessions get and what that means; then the sections, each
// value with a plain name, Claude's key, the file it wins from and what it
// wins over; lists (permission rules, hooks) show every item with its file.
// The settings files follow, highest first. Values in the user's, the
// project's and the local file can be set and removed (harness.setSetting);
// removing takes a confirmation.

import { closeView, type PaneId } from "@dev-hub/core/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
} from "@dev-hub/core/ui";
import { PlusIcon } from "lucide-react";
import { useId, useState, type MouseEvent } from "react";
import {
  formatValue,
  isWritable,
  SCOPE_HINT,
  SCOPE_LABEL,
  shortPath,
  showValue,
  takesOver,
  type Shown,
} from "./format.ts";
import { useAction, useHarnessChanges, useVerb } from "./load.ts";
import { Clipped, LoadError, RowsSkeleton, ScopeBadge } from "./parts.tsx";
import {
  hintOf,
  inForce,
  inReadingOrder,
  nameOf,
  PRECEDENCE,
  sectionOf,
  SECTIONS,
  summarize,
} from "./settings-words.ts";
import { RowMenu, type RowAction } from "./RowMenu.tsx";
import { fileValue, SettingDialog, type SettingTarget } from "./SettingDialog.tsx";
import type { Scope, Setting, SettingsFile } from "./types.ts";

type Settings = { files: SettingsFile[]; settings: Setting[] };
type Project = { id: string; name: string; path: string };

/** A removal waiting for its confirmation: the key from one file, or one item of a list. */
type Removal = { setting: Setting; scope: Scope; item?: number };

/** A file's state when it isn't simply read: a missing file is no status, an invalid one is. */
const STATE: Partial<Record<SettingsFile["state"], { text: string; tone: string }>> = {
  missing: { text: "No file", tone: "bg-status-neutral-soft text-status-neutral" },
  invalid: { text: "Ignored", tone: "bg-status-danger-soft text-status-danger" },
};

export function SettingsView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const projectId = params.projectId ?? "";
  const [result, reload] = useVerb<Settings>("harness.settings", { projectId });
  const [projects, reloadProjects] = useVerb<{ projects: Project[] }>("projects.list", {});
  const [editing, setEditing] = useState<SettingTarget | null>(null);
  const [removing, setRemoving] = useState<Removal | null>(null);
  useHarnessChanges(reload);
  const project =
    projects.state === "ready" ? projects.data.projects.find((p) => p.id === projectId) : undefined;
  const gone = projects.state === "ready" && !project;

  return (
    <div className="@container h-full min-h-0 overflow-y-auto">
      <div className="mx-auto flex max-w-content flex-col gap-8 p-4 @lg:p-6">
        {result.state === "loading" && <RowsSkeleton label="Loading settings" />}
        {result.state === "error" &&
          (gone ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>This project is no longer in dev-hub</EmptyTitle>
                <EmptyDescription>It was removed, so it has no settings to show.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button variant="outline" onClick={() => closeView(pane, { replace: true })}>
                  Close
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <LoadError
              title="Couldn't read the settings"
              message={result.message}
              retry={() => {
                reloadProjects();
                reload();
              }}
            />
          ))}
        {result.state === "ready" && (
          <>
            <Summary settings={result.data.settings} project={project} />
            <SettingList settings={result.data.settings} edit={setEditing} remove={setRemoving} />
            <Files files={result.data.files} project={project} />
            <SettingDialog
              projectId={projectId}
              project={project}
              files={result.data.files}
              target={editing}
              onClose={() => setEditing(null)}
            />
            <ConfirmRemoval
              projectId={projectId}
              removal={removing}
              onClose={() => setRemoving(null)}
            />
          </>
        )}
      </div>
    </div>
  );
}

/** What sessions here get, in two sentences, and the files' order: the page's answer at a glance. */
function Summary({ settings, project }: { settings: Setting[]; project?: Project }) {
  const { model, rules, terminalMode } = summarize(settings);
  const where = project ? (
    <>
      In <span className="font-medium text-foreground">{project.name}</span>, sessions
    </>
  ) : (
    "Sessions here"
  );
  return (
    <section
      className="flex flex-col gap-2 rounded-lg border bg-muted/40 px-4 py-3"
      aria-label="Summary"
    >
      <p className="text-sm text-muted-foreground">
        {where} use <span className="font-medium text-foreground">{model.text}</span>{" "}
        {fromText(model.from)}. {rules} Each session's permission mode is picked in its composer;{" "}
        <span className="font-mono">claude</span> in a terminal starts in{" "}
        <span className="font-medium text-foreground">{terminalMode.name}</span>{" "}
        {fromText(terminalMode.from)}.
      </p>
      <p className="text-xs text-muted-foreground">
        Each value below names the file it comes from: Managed, Local, Project or Personal, listed
        with their paths under Settings files at the end. {PRECEDENCE}
      </p>
    </section>
  );
}

/** Where a summary value comes from, in words: "(local file)", or Claude Code's default. */
const fromText = (scope: Scope | null) =>
  scope ? `(${SCOPE_LABEL[scope].toLowerCase()} file)` : "(Claude Code's default)";

function Files({ files, project }: { files: SettingsFile[]; project?: Project }) {
  const headingId = useId();
  return (
    <section className="flex flex-col gap-2" aria-labelledby={headingId}>
      <div className="flex flex-col gap-0.5">
        <h2 id={headingId} className="text-sm font-medium">
          Settings files
        </h2>
        <p className="text-xs text-muted-foreground">
          Highest first: where two set the same value, the higher one wins. Lists join across files.
        </p>
      </div>
      <ol className="flex flex-col divide-y rounded-lg border text-sm">
        {files.toReversed().map((f) => (
          <li key={f.path} className="flex min-w-0 flex-col gap-1 px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <ScopeBadge scope={f.scope} file={f.path} />
              <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                {SCOPE_HINT[f.scope]}
              </span>
              {STATE[f.state] && (
                <Badge className={STATE[f.state]!.tone}>{STATE[f.state]!.text}</Badge>
              )}
            </div>
            <Clipped
              text={shortPath(f.path, project)}
              className="font-mono text-xs text-muted-foreground"
            />
            {f.problems.map((p) => (
              <p key={p} className="text-xs text-destructive">
                {p}
              </p>
            ))}
          </li>
        ))}
      </ol>
    </section>
  );
}

function SettingList({
  settings,
  edit,
  remove,
}: {
  settings: Setting[];
  edit: (target: SettingTarget) => void;
  remove: (removal: Removal) => void;
}) {
  const [filter, setFilter] = useState("");
  const idBase = useId();
  const q = filter.trim().toLowerCase();
  const shown = inReadingOrder(
    q
      ? settings.filter((s) =>
          [
            s.key,
            nameOf(s.key).name,
            hintOf(s).text ?? "",
            s.description ?? "",
            formatValue(s.value),
          ].some((t) => t.toLowerCase().includes(q)),
        )
      : settings,
  );

  return (
    <section className="flex flex-col gap-6" aria-label="Settings in force">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {settings.length > 0 && (
          <Input
            aria-label="Filter settings"
            placeholder="Filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="h-8 min-w-0 flex-1 text-sm"
          />
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={() => edit({ setting: null, scope: "project" })}
        >
          <PlusIcon />
          Set a value
        </Button>
      </div>
      {settings.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No settings: Claude Code uses its defaults. Set one to write .claude/settings.json.
        </p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No setting matches “{filter}”.</p>
      ) : (
        SECTIONS.map(({ id, title, hint }) => {
          const group = shown.filter((s) => sectionOf(s.key) === id);
          if (group.length === 0) return null;
          const headingId = `${idBase}-${id}`;
          return (
            <section key={id} className="flex flex-col gap-2" aria-labelledby={headingId}>
              <div className="flex flex-col gap-0.5">
                <h2 id={headingId} className="text-sm font-medium">
                  {title}
                </h2>
                {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
              </div>
              <ul className="flex flex-col divide-y rounded-lg border text-sm">
                {group.map((s) => (
                  // A value row shows its "…" while any of it is hovered; a list's items have their own.
                  <li
                    key={s.key}
                    className={cn(
                      "flex min-w-0 flex-col gap-1 px-4 py-3",
                      s.kind === "value" && "group/row",
                    )}
                  >
                    {s.kind === "value" ? (
                      <ValueRow setting={s} edit={edit} remove={remove} />
                    ) : (
                      <ListRow setting={s} edit={edit} remove={remove} />
                    )}
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </section>
  );
}

type RowProps = {
  setting: Setting;
  edit: (target: SettingTarget) => void;
  remove: (removal: Removal) => void;
};

/** A setting's plain name with Claude's key beside it, the head of its row; a list adds its count. */
function SettingName({ setting, count }: { setting: Setting; count?: number }) {
  const { name, mono, code } = nameOf(setting.key);
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
      <span className={cn("font-medium wrap-anywhere", mono && "font-mono")}>
        {name}
        {count !== undefined && (
          <span className="ms-1.5 font-sans font-normal text-muted-foreground">{count}</span>
        )}
      </span>
      {code && (
        <span className="font-mono text-xs text-muted-foreground wrap-anywhere">{code}</span>
      )}
    </span>
  );
}

/** What a setting does, on one line with the rest on hover, and whether Claude Code deprecated it. */
function SettingHint({ setting }: { setting: Setting }) {
  const { text, deprecated } = hintOf(setting);
  if (!text && !deprecated) return null;
  return (
    <div className="flex min-w-0 items-start gap-2 text-xs text-muted-foreground">
      {deprecated && (
        <Badge className="bg-status-warning-soft text-status-warning">Deprecated</Badge>
      )}
      {text && <Clipped text={text} lines={2} className="flex-1" />}
    </div>
  );
}

function ValueRow({ setting, edit, remove }: RowProps) {
  const from = setting.from?.scope;
  const actions: RowAction[] = [
    { label: "Edit…", onSelect: () => edit({ setting, scope: writableOr(from) }) },
  ];
  if (from && isWritable(from)) {
    actions.push({
      label: `Remove from ${SCOPE_LABEL[from]}…`,
      destructive: true,
      onSelect: () => remove({ setting, scope: from }),
    });
  }
  return (
    <>
      <RowMenu label={setting.key} actions={actions} className="items-start">
        <SettingName setting={setting} />
        {setting.from && <ScopeBadge scope={setting.from.scope} file={setting.from.path} />}
      </RowMenu>
      <div className="min-w-0">
        <ShownValue shown={showValue(setting.key, setting.value)} />
      </div>
      <SettingHint setting={setting} />
      {setting.overrides.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>Wins over</span>
          {setting.overrides.map((o) => (
            <div key={o.scope} className="flex min-w-0 items-start gap-1.5">
              <ScopeBadge scope={o.scope} file={o.path} />
              <div className="min-w-0 line-through">
                <ShownValue shown={showValue(setting.key, o.value)} />
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function ListRow({ setting, edit, remove }: RowProps) {
  const own = setting.entries.find((e) => isWritable(e.scope))?.scope;
  return (
    <>
      <RowMenu
        label={setting.key}
        actions={[
          { label: "Edit list…", onSelect: () => edit({ setting, scope: writableOr(own) }) },
        ]}
        className="items-start"
      >
        <SettingName setting={setting} count={inForce(setting).length} />
      </RowMenu>
      <SettingHint setting={setting} />
      <ul className="flex flex-col gap-1 pt-1">
        {setting.entries.map((e, i) => {
          // Which of its file's items this is, for removing that one.
          const item = setting.entries.slice(0, i).filter((x) => x.scope === e.scope).length;
          return (
            <li key={i} className="flex min-w-0 flex-col">
              <RowMenu
                label={formatValue(e.value)}
                className="items-start"
                actions={
                  isWritable(e.scope)
                    ? [
                        {
                          label: `Remove from ${SCOPE_LABEL[e.scope]}…`,
                          destructive: true,
                          onSelect: () => remove({ setting, scope: e.scope, item }),
                        },
                      ]
                    : []
                }
              >
                <div
                  className={cn(
                    "min-w-0 flex-1 py-0.5",
                    e.ignored && "text-muted-foreground line-through",
                  )}
                >
                  <ShownValue shown={showValue(setting.key, e.value)} />
                </div>
                <ScopeBadge scope={e.scope} file={e.path} />
              </RowMenu>
              {e.ignored && (
                <span className="text-xs text-muted-foreground">Ignored: {e.ignored}</span>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** A settings value drawn for reading (format.ts `showValue` shapes it). */
function ShownValue({ shown }: { shown: Shown }) {
  switch (shown.kind) {
    case "text": {
      const text = (
        <span className={cn("wrap-anywhere", shown.mono && "font-mono text-xs")}>{shown.text}</span>
      );
      // Only a note gets a wrapper: an inline-flex box would drop a parent's line-through.
      if (!shown.note) return text;
      return (
        <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
          {text}
          <span className="font-mono text-xs text-muted-foreground">{shown.note}</span>
        </span>
      );
    }
    case "rule":
      return (
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <Badge variant="secondary" className="font-mono">
            {shown.tool}
          </Badge>
          {shown.target === null ? (
            <span className="text-xs text-muted-foreground">every use</span>
          ) : (
            <span className="font-mono text-xs wrap-anywhere">{shown.target}</span>
          )}
        </span>
      );
    case "hook":
      return (
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">
            {shown.matcher ? (
              <>
                For <span className="font-mono">{shown.matcher}</span>
              </>
            ) : (
              "For every match"
            )}
          </span>
          {shown.commands.map((c, i) => (
            <span key={i} className="font-mono text-xs wrap-anywhere">
              {c}
            </span>
          ))}
        </span>
      );
    case "list":
      return (
        <ul className="flex flex-col gap-1">
          {shown.items.map((item, i) => (
            <li key={i}>
              <ShownValue shown={item} />
            </li>
          ))}
        </ul>
      );
    case "fields":
      return (
        <dl className="flex min-w-0 flex-col gap-1">
          {shown.fields.map(([k, v]) => (
            <div key={k} className="flex min-w-0 flex-wrap items-baseline gap-x-3">
              <dt className="font-mono text-xs text-muted-foreground">{k}</dt>
              <dd className="min-w-0">
                <ShownValue shown={v} />
              </dd>
            </div>
          ))}
        </dl>
      );
  }
}

/** The scope to edit in: the given one when dev-hub may write it, else the project's file. */
const writableOr = (scope: Scope | undefined): Scope =>
  scope && isWritable(scope) ? scope : "project";

function ConfirmRemoval({
  projectId,
  removal,
  onClose,
}: {
  projectId: string;
  removal: Removal | null;
  onClose: () => void;
}) {
  const { busy, error, run, clear } = useAction();
  const confirm = async (event: MouseEvent) => {
    event.preventDefault(); // Keep the dialog open until the verb answers.
    if (!removal) return;
    const { setting, scope, item } = removal;
    const secret = setting.key.startsWith("env.");
    const base = {
      projectId,
      scope,
      key: setting.key,
      ...(secret ? {} : { expected: { value: fileValue(setting, scope) } }),
    };
    let input: Record<string, unknown> = { ...base, remove: true };
    if (item !== undefined) {
      const rest = ((fileValue(setting, scope) as unknown[] | undefined) ?? []).filter(
        (_, i) => i !== item,
      );
      if (rest.length > 0) input = { ...base, value: rest };
    }
    if (await run("harness.setSetting", input)) onClose();
  };
  const items = removal?.setting.kind === "list" ? fileValue(removal.setting, removal.scope) : null;
  const itemText =
    removal?.item !== undefined && Array.isArray(items) ? formatValue(items[removal.item]) : null;
  return (
    <AlertDialog
      open={removal !== null}
      onOpenChange={(open) => {
        if (!open) {
          clear();
          onClose();
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Remove {itemText === null ? removal?.setting.key : "this item"}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {removal &&
              (removal.item !== undefined
                ? `It goes from ${removal.setting.key} in the ${SCOPE_LABEL[removal.scope].toLowerCase()} settings file; the other items stay.`
                : `It goes from the ${SCOPE_LABEL[removal.scope].toLowerCase()} settings file. ${takesOver(removal.setting, removal.scope)}`)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {itemText !== null && <p className="font-mono text-xs wrap-anywhere">{itemText}</p>}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={confirm}>
            {busy ? "Removing…" : "Remove"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
