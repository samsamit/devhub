// The `harness` view: one project's skills, agents and rules as Claude Code
// finds them, then dev-hub's library (when it is on), which every session
// loads, and the project's personal library, which only its sessions load. A
// row opens the file beside it; the menu of a library row or a project skill
// or agent copies or moves it between those three places; Settings opens the
// merged settings; New creates a skill, agent or rule. Loaded on open, on
// Refresh and when dev-hub changes a harness file.

import {
  openSettings,
  openView,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
  type PaneId,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
  NativeSelect,
  NativeSelectOption,
} from "@dev-hub/core/ui";
import { PlusIcon, RefreshCwIcon, SlidersHorizontalIcon } from "lucide-react";
import { useState } from "react";
import { CopyDialog, type CopyTarget } from "./CopyDialog.tsx";
import {
  KIND_TITLE,
  libraryItemName,
  sameNameElsewhere,
  SCOPE_LABEL,
  shortPath,
  type Place,
} from "./format.ts";
import { useHarnessChanges, useVerb } from "./load.ts";
import { NewFileDialog } from "./NewFileDialog.tsx";
import { RowMenu, useAfterClose } from "./RowMenu.tsx";
import {
  Clipped,
  LoadError,
  OverriddenBadge,
  ProblemBadge,
  RowsSkeleton,
  ScopeBadge,
} from "./parts.tsx";
import { chooseProject, rememberProject } from "./project-choice.ts";
import type { HarnessFile, HarnessKind, PluginDir } from "./types.ts";

type Project = { id: string; name: string; path: string };

const KINDS: HarnessKind[] = ["skill", "agent", "rule"];

const EMPTY_TEXT: Record<HarnessKind, string> = {
  skill: "No skills. Add one as .claude/skills/<name>/SKILL.md in the project or ~/.claude.",
  agent: "No agents. Add one as .claude/agents/<name>.md in the project or ~/.claude.",
  rule: "No rules. Claude reads CLAUDE.md and .claude/rules/*.md as instructions.",
};

const NEW_LABEL: Record<HarnessKind, string> = {
  skill: "Skill",
  agent: "Agent",
  rule: "Rule (CLAUDE.md or .claude/rules)",
};

const KIND_LABEL: Record<HarnessKind, string> = { skill: "Skill", agent: "Agent", rule: "Rule" };

/** Where a file or settings view opens from this view: beside it when it is in the center. */
const besides = (pane: PaneId): PaneId => (pane === "center" ? "right" : "center");

export function HarnessView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const [projects, retryProjects] = useVerb<{ projects: Project[] }>("projects.list", {});
  const [picked, setPicked] = useState<string>();

  if (projects.state === "loading") {
    return (
      <div className="p-4">
        <RowsSkeleton label="Loading projects" />
      </div>
    );
  }
  if (projects.state === "error") {
    return (
      <div className="p-4">
        <LoadError
          title="Couldn't load projects"
          message={projects.message}
          retry={retryProjects}
        />
      </div>
    );
  }
  const list = projects.data.projects;
  if (list.length === 0) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyTitle>No projects yet</EmptyTitle>
          <EmptyDescription>
            The harness belongs to a project folder. Add one first.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => openSettings(SETTINGS_PROJECTS, SETTINGS_PROJECTS_ADD)}>
            Add a project folder
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  const projectId = chooseProject(
    list.map((p) => p.id),
    picked ?? params.projectId,
  );
  const pick = (id: string) => {
    setPicked(id);
    rememberProject(id);
  };
  return (
    <ProjectHarness key={projectId} projects={list} projectId={projectId} pick={pick} pane={pane} />
  );
}

function ProjectHarness({
  projects,
  projectId,
  pick,
  pane,
}: {
  projects: Project[];
  projectId: string;
  pick: (id: string) => void;
  pane: PaneId;
}) {
  const [files, reload] = useVerb<{ files: HarnessFile[]; plugins: PluginDir[] }>("harness.list", {
    projectId,
  });
  const plugins = files.state === "ready" ? files.data.plugins : [];
  const library = plugins.find((p) => (p.place ?? "library") === "library") ?? null;
  const personal = plugins.find((p) => p.place === "personal") ?? null;
  const project = projects.find((p) => p.id === projectId);
  const [creating, setCreating] = useState<HarnessKind | null>(null);
  const [copying, setCopying] = useState<CopyTarget | null>(null);
  const { later, onCloseAutoFocus } = useAfterClose();
  useHarnessChanges(reload);
  const openFile = (file: HarnessFile, inProject = projectId) =>
    openView(
      { kind: "harness.file", params: { projectId: inProject, path: file.path, name: file.name } },
      besides(pane),
    );

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b px-4 py-2">
        {/* Grows into the row's spare width, so at phone width it shares the row with the actions. */}
        <NativeSelect
          aria-label="Project"
          size="sm"
          className="max-w-64 min-w-0 flex-1 basis-24"
          value={projectId}
          onChange={(e) => pick(e.target.value)}
        >
          {projects.map((p) => (
            <NativeSelectOption key={p.id} value={p.id}>
              {p.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <div className="ms-auto flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                <PlusIcon />
                New
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus}>
              {KINDS.map((kind) => (
                <DropdownMenuItem key={kind} onSelect={later(() => setCreating(kind))}>
                  {NEW_LABEL[kind]}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              openView({ kind: "harness.settings", params: { projectId } }, besides(pane))
            }
          >
            <SlidersHorizontalIcon />
            Claude settings
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh"
            title="Refresh"
            onClick={reload}
          >
            <RefreshCwIcon />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-content flex-col gap-6 p-4 @lg:p-6">
          {files.state === "loading" && <RowsSkeleton label="Loading the harness" />}
          {files.state === "error" && (
            <LoadError title="Couldn't read the harness" message={files.message} retry={reload} />
          )}
          {files.state === "ready" &&
            KINDS.map((kind) => (
              <KindSection
                key={kind}
                kind={kind}
                files={files.data.files.filter((f) => f.kind === kind && !inPlugin(f))}
                all={files.data.files}
                project={project}
                open={openFile}
                // A project item has somewhere to go only while a library is loaded.
                copy={library || personal ? setCopying : undefined}
              />
            ))}
          {files.state === "ready" && !personal && <PersonalProblems projectId={projectId} />}
          {files.state === "ready" && personal && (
            <PluginSection
              id="harness-personal"
              from="personal"
              title="Project library"
              blurb={`Your skills and agents for ${project?.name ?? "this project"} only, kept in dev-hub and out of its repo; offered as ${personal.name}:<name>.`}
              empty="Nothing here yet. Use New and choose Project library, or copy an item here from its menu."
              plugin={personal}
              files={files.data.files.filter((f) => f.scope === "personal")}
              all={files.data.files}
              project={project}
              open={openFile}
              copy={setCopying}
            />
          )}
          {files.state === "ready" && library && (
            <PluginSection
              id="harness-library"
              from="library"
              title="Library"
              blurb={`Your skills and agents, offered in every session dev-hub starts as ${library.name}:<name>.`}
              empty="Nothing in the library yet. Use New and choose Library to add a skill or agent."
              plugin={library}
              files={files.data.files.filter((f) => f.scope === "library")}
              all={files.data.files}
              project={project}
              open={openFile}
              copy={setCopying}
            />
          )}
        </div>
      </div>
      <NewFileDialog
        projectId={projectId}
        library={library}
        personal={personal}
        kind={creating}
        onClose={() => setCreating(null)}
        onCreated={(file) => {
          setCreating(null);
          openFile(file);
        }}
      />
      <CopyDialog
        target={copying}
        projects={projects}
        projectId={projectId}
        places={{ library: library !== null, personal: personal !== null }}
        onClose={() => setCopying(null)}
        onCopied={(into, file) => {
          setCopying(null);
          // Show the copy beside the item it came from.
          if (into !== projectId) pick(into);
          openFile(file, into);
        }}
      />
    </div>
  );
}

/** Whether a file lives in one of dev-hub's libraries, shown in its own section. */
const inPlugin = (f: HarnessFile) => f.scope === "library" || f.scope === "personal";

/** The "…" menu of an item library.copy can take, when it has a name the verb takes. */
function copyActions(
  file: HarnessFile,
  root: string | undefined,
  from: Place,
  copy: (target: CopyTarget) => void,
) {
  const name = root && file.kind !== "rule" ? libraryItemName(file.path, root) : null;
  return name ? [{ label: "Copy or move…", onSelect: () => copy({ file, name, from }) }] : [];
}

function KindSection({
  kind,
  files,
  all,
  project,
  open,
  copy,
}: {
  kind: HarnessKind;
  files: HarnessFile[];
  /** Every listed file, to find the same name in another place. */
  all: HarnessFile[];
  project?: Project;
  open: (file: HarnessFile) => void;
  copy?: (target: CopyTarget) => void;
}) {
  const claudeDir = project && `${project.path.replace(/\/+$/, "")}/.claude`;
  return (
    <section className="flex flex-col gap-2" aria-labelledby={`harness-${kind}`}>
      <h2 id={`harness-${kind}`} className="text-sm font-medium">
        {KIND_TITLE[kind]} <span className="text-muted-foreground">{files.length}</span>
      </h2>
      {files.length === 0 ? (
        <p className="text-sm text-muted-foreground">{EMPTY_TEXT[kind]}</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {files.map((file) => (
            <li key={file.path}>
              <RowMenu
                label={file.name}
                actions={
                  file.scope === "project" && copy
                    ? copyActions(file, claudeDir, "project", copy)
                    : []
                }
                className={ROW_MENU_SPACE}
              >
                <FileRow
                  file={file}
                  project={project}
                  open={() => open(file)}
                  same={sameNameElsewhere(file, all)}
                />
              </RowMenu>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * A library's skills and agents, shown apart from the project's: the common
 * library (every project) or the project's personal one (this project only).
 */
function PluginSection({
  id,
  from,
  title,
  blurb,
  empty,
  plugin,
  files,
  all,
  project,
  open,
  copy,
}: {
  id: string;
  from: Place;
  title: string;
  blurb: string;
  empty: string;
  plugin: PluginDir;
  files: HarnessFile[];
  all: HarnessFile[];
  project?: Project;
  open: (file: HarnessFile) => void;
  copy: (target: CopyTarget) => void;
}) {
  return (
    <section className="flex flex-col gap-2" aria-labelledby={id}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 id={id} className="text-sm font-medium">
          {title} <span className="text-muted-foreground">{files.length}</span>
        </h2>
        <p className="text-sm text-muted-foreground" title={plugin.path}>
          {blurb}
        </p>
      </div>
      {files.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {files.map((file) => {
            const shown = withoutPrefix(file.name, plugin.name);
            const actions = copyActions(file, plugin.path, from, copy);
            return (
              <li key={file.path}>
                <RowMenu label={shown} actions={actions} className={ROW_MENU_SPACE}>
                  <FileRow
                    file={file}
                    open={() => open(file)}
                    project={project}
                    title={shown}
                    label={KIND_LABEL[file.kind]}
                    same={sameNameElsewhere(file, all)}
                  />
                </RowMenu>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The row's room for its "…" menu, level with the row's name. */
const ROW_MENU_SPACE = "items-start gap-0 pe-1 @md:gap-2 @md:pe-2 [&>button:last-child]:mt-2.5";

/** A library item's name without the plugin prefix its section already names. */
const withoutPrefix = (name: string, plugin: string) =>
  name.startsWith(`${plugin}:`) ? name.slice(plugin.length + 1) : name;

function FileRow({
  file,
  open,
  project,
  title = file.name,
  label,
  same = [],
}: {
  file: HarnessFile;
  open: () => void;
  project?: Project;
  /** The name shown, when it differs from the file's (the library drops its prefix). */
  title?: string;
  /** Shown beside the scope badge (the library's rows show their kind). */
  label?: string;
  /** Items of the same name under another prefix, loaded beside this one. */
  same?: HarnessFile[];
}) {
  return (
    <Item asChild size="sm">
      <Button
        variant="ghost"
        onClick={open}
        className="h-auto min-w-0 flex-1 flex-nowrap items-start justify-start gap-3 rounded-none text-left font-normal whitespace-normal"
      >
        <ItemContent className="min-w-0 gap-1">
          <ItemTitle className="line-clamp-none w-full min-w-0 flex-wrap">
            <span className="min-w-0 wrap-anywhere">{title}</span>
            {file.problems.length > 0 && <ProblemBadge count={file.problems.length} />}
            {file.shadowedBy && <OverriddenBadge />}
            {same.length > 0 && <SameNameBadge file={file} same={same} />}
          </ItemTitle>
          <ItemDescription className="line-clamp-none text-pretty">
            {file.description ? (
              <Clipped text={file.description} lines={3} focusable={false} />
            ) : file.kind === "rule" ? (
              "Loaded in every session"
            ) : (
              <span className="italic">No description</span>
            )}
          </ItemDescription>
          <div className="flex min-w-0 items-center gap-2 pt-0.5">
            {label && <Badge variant="outline">{label}</Badge>}
            <ScopeBadge scope={file.scope} focusable={false} />
            <Clipped
              focusable={false}
              text={shortPath(file.path, project)}
              className="font-mono text-xs text-muted-foreground"
            />
          </div>
        </ItemContent>
      </Button>
    </Item>
  );
}

/**
 * The same name in another place: Claude Code loads both under different
 * names (`foo` and `personal:foo`), so neither is overridden; a request has
 * to name the one it means.
 */
function SameNameBadge({ file, same }: { file: HarnessFile; same: HarnessFile[] }) {
  const where = [...new Set(same.map((f) => SCOPE_LABEL[f.scope]))].join(", ");
  const names = [file, ...same].map((f) => f.name).join(", ");
  return (
    <Badge
      variant="outline"
      title={`Claude Code loads all of ${names}; none overrides another. Ask for the one you mean by its full name.`}
    >
      Also in {where}
    </Badge>
  );
}

/**
 * Why the project's personal library isn't loaded (a broken plugin.json, or
 * one named like the library), from library.personal; nothing while the
 * library feature is off (the verb isn't there) or nothing is wrong.
 */
function PersonalProblems({ projectId }: { projectId: string }) {
  const [info] = useVerb<{ folder: string; problems: string[] }>("library.personal", {
    projectId,
  });
  if (info.state !== "ready" || info.data.problems.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" aria-labelledby="harness-personal">
      <h2 id="harness-personal" className="text-sm font-medium">
        Project library
      </h2>
      <Alert>
        <AlertTitle>Not loaded into this project's sessions</AlertTitle>
        <AlertDescription className="flex flex-col gap-1">
          {info.data.problems.map((p) => (
            <span key={p} className="wrap-break-word">
              {p}
            </span>
          ))}
          <span className="font-mono text-xs wrap-anywhere">
            {info.data.folder}/.claude-plugin/plugin.json
          </span>
        </AlertDescription>
      </Alert>
    </section>
  );
}
