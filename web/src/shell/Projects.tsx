// Settings' two project pages (docs/specs/settings-projects.md, section 1).
// Projects is the project list: a feature that keeps it draws it there (a
// `settingsParts` entry on `SETTINGS_PROJECTS`: adding, editing, removing).
// Project settings is one project's settings: a project picker at the top
// (the project chosen last when no item names one), then its parts in a
// second navigation, one shown beside it. The parts are the running
// features' customisations (P8, core's generic form edits each) and the parts
// features add (`projectSettings`). Switching project keeps the part. The
// shell knows no feature: projects come from the sidebar tree's roots, so it
// lists none of its own.

import {
  SETTINGS_PROJECT_SETTINGS,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
  createTreeStore,
  groupBy,
  listenToHub,
  loadCustomisations,
  openSettings,
  parseTreeKey,
  projectLabel,
  projectSettingsItem,
  readProjectSettingsItem,
  type SettingsPageProps,
  type TreeSource,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from "@dev-hub/core/ui";
import { ArrowLeftIcon, ChevronRightIcon, RotateCwIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import { useShellUi } from "../features.ts";
import { CustomiseForm } from "./Customise.tsx";
import { useNarrowBox } from "./use-narrow.ts";

type Loaded =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      forms: { feature: string; name: string; label: string; group?: string; order?: number }[];
    };

/** One entry of a project's navigation: a feature's part or a customisation. */
type ProjectPart = {
  id: string;
  title: string;
  group: string;
  order: number;
  icon?: ComponentType<{ className?: string }>;
  render: (project: string) => ReactNode;
};

type Choice = { id: string; label: string; detail?: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

function Nothing({
  heading,
  line,
  children,
}: {
  heading: string;
  line: string;
  children?: ReactNode;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{heading}</EmptyTitle>
        <EmptyDescription>{line}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}

/** Settings, Projects: the list the projects feature draws, and nothing of one project's. */
export function ProjectsSettings({ item }: SettingsPageProps) {
  const parts = useShellUi().settingsParts.filter((part) => part.page === SETTINGS_PROJECTS);
  if (parts.length === 0) {
    return (
      <Nothing
        heading="No project list"
        line="Turn on Projects under Features to add projects and open their settings."
      />
    );
  }
  return (
    <div className="flex flex-col gap-6">
      {parts.map(({ id, Part }) => (
        <Part key={id} item={item} />
      ))}
    </div>
  );
}

/** Where the project chosen last is kept, for Project settings opened without one. */
const LAST_PROJECT = "dev-hub.settings.project";

function lastProject(): string | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LAST_PROJECT) ?? "null");
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

function rememberProject(project: string) {
  try {
    localStorage.setItem(LAST_PROJECT, JSON.stringify(project));
  } catch {
    // Storage full or refused: the page starts at the first project next time.
  }
}

/**
 * Settings, Project settings: the project its item names, else the one chosen
 * last, else the first; with none yet, the way to add one.
 */
export function ProjectSettings({ item }: SettingsPageProps) {
  const at = readProjectSettingsItem(item);
  const { choices, loading } = useProjectChoices(useShellUi().tree.sources);
  const last = lastProject();
  const project =
    at?.project ??
    (last && choices.some((c) => c.id === last) ? last : undefined) ??
    choices[0]?.id;
  if (project) {
    return <ProjectPage key={project} project={project} part={at?.part} choices={choices} />;
  }
  if (loading) return <Skeleton className="h-24" aria-label="Loading the projects" />;
  return (
    <Nothing heading="No projects yet" line="Add a project folder to change its settings here.">
      <Button size="sm" onClick={() => openSettings(SETTINGS_PROJECTS, SETTINGS_PROJECTS_ADD)}>
        Add a project
      </Button>
    </Nothing>
  );
}

/**
 * The projects the sidebar's tree has as roots, by id, with their names and
 * folders, and whether they are still loading. Read as one text, so a change
 * deeper in the tree (a session's status) doesn't re-render the page: only
 * the projects' own do.
 */
function useProjectChoices(sources: readonly TreeSource[]): {
  choices: Choice[];
  loading: boolean;
} {
  const store = useMemo(() => createTreeStore(sources), [sources]);
  useEffect(() => store.start(), [store]);
  const read = useCallback(() => {
    const shape = store.getState();
    const choices = shape.roots.flatMap((key) => {
      const ref = parseTreeKey(key);
      const node = shape.nodes.get(key);
      return ref?.kind === "project"
        ? [{ id: ref.id, label: node?.label ?? ref.id, detail: node?.detail }]
        : [];
    });
    const loading = shape.loads.some(({ load }) => load.state === "loading");
    return JSON.stringify({ choices, loading });
  }, [store]);
  const text = useSyncExternalStore(store.subscribe, read, read);
  return useMemo(() => JSON.parse(text) as { choices: Choice[]; loading: boolean }, [text]);
}

/** The running features' customisations for one project: their names, loaded and kept current. */
function useProjectForms(project: string): [Loaded, (quiet?: boolean) => void] {
  const [state, setState] = useState<Loaded>({ status: "loading" });
  const reads = useRef(0);
  const load = useCallback(
    (quiet = false) => {
      const asked = ++reads.current;
      if (!quiet) setState({ status: "loading" });
      loadCustomisations(project).then(
        // Only the latest read counts: an older answer may land after a newer one.
        (items) =>
          asked === reads.current &&
          setState({
            status: "ready",
            forms: items.map(({ feature, name, label, group, order }) => ({
              feature,
              name,
              label,
              group,
              order,
            })),
          }),
        (error: unknown) =>
          asked === reads.current &&
          !quiet &&
          setState({ status: "error", message: message(error) }),
      );
    },
    [project],
  );
  useEffect(() => load(), [load]);
  // A feature switched on or off adds or drops its forms, without the skeleton.
  useEffect(() => listenToHub({ onEvent: (e) => e.type === "hub.features" && load(true) }), [load]);
  return [state, load];
}

/**
 * The page's width, in px, from which the parts list sits beside the part: the list's 12rem
 * and its gap, and room for a form or a preview in the part. Narrower (a phone, or a
 * mid-size window, where Settings' own list takes its share) it goes one level at a time.
 */
const PARTS_BESIDE = 700;

function ProjectPage({
  project,
  part,
  choices,
}: {
  project: string;
  part?: string;
  choices: Choice[];
}) {
  const ui = useShellUi();
  const root = useRef<HTMLDivElement>(null);
  const measured = useNarrowBox(root, PARTS_BESIDE);
  const narrow = measured === true;
  const [forms, reload] = useProjectForms(project);
  useEffect(() => rememberProject(project), [project]);
  const chosen = choices.find((c) => c.id === project);
  const name = chosen?.label ?? projectLabel(project) ?? project;

  const entries = useMemo<ProjectPart[]>(() => {
    const own: ProjectPart[] = ui.projectSettings.map((p) => ({
      id: p.id,
      title: p.title,
      group: p.group ?? title(p.feature),
      order: p.order ?? 0,
      icon: p.icon,
      render: (id) => <p.Part project={id} />,
    }));
    const custom: ProjectPart[] =
      forms.status === "ready"
        ? forms.forms.map((f) => ({
            id: `${f.feature}.${f.name}`,
            title: f.label === f.name ? title(f.label) : f.label,
            // A registration may sit in another group, beside a part it belongs with.
            group: f.group ?? title(f.feature),
            order: f.order ?? 0,
            render: (id) => <CustomiseForm project={id} feature={f.feature} name={f.name} />,
          }))
        : [];
    // Stable: equal orders keep the features' parts first, then the customisations.
    return [...own, ...custom].sort((a, b) => a.order - b.order);
  }, [ui.projectSettings, forms]);
  const groups = groupBy(entries, (e) => e.group);
  const ordered = groups.flatMap(([, list]) => list);
  const asked = part ? ordered.find((e) => e.id === part) : undefined;
  // A part named but not there yet (customisations loading) waits; one that is gone gives way.
  const waiting = part !== undefined && !asked && forms.status === "loading";
  // Not measured yet (the first render, before paint): no part, rather than mount one the
  // narrow layout drops at once.
  const current =
    measured === null ? undefined : (asked ?? (narrow || waiting ? undefined : ordered[0]));
  const go = (next: string, id?: string) =>
    openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(next, id));

  const nav = (
    <PartsNav
      groups={groups}
      current={current?.id}
      narrow={narrow}
      onChoose={(id) => go(project, id)}
      forms={forms}
      onRetry={() => reload()}
    />
  );
  return (
    // Narrow, the page scrolls in Settings' scroll area, under its sticky bar. Wide, it fills
    // that area: the bar stays, and the parts and the part beside them each scroll (T-110).
    <div ref={root} className={cn("flex flex-col gap-4", narrow ? "min-h-full" : "h-full min-h-0")}>
      <ProjectBar
        project={project}
        name={name}
        detail={chosen?.detail}
        choices={choices}
        // On a phone a part goes back to the project's parts (Settings' own control, to its
        // pages, is above).
        back={
          narrow && current
            ? { label: `All of ${name}'s settings`, run: () => go(project) }
            : undefined
        }
        onSwitch={(next) => go(next, current?.id ?? part)}
      />
      {narrow ? (
        current ? (
          <PartView key={current.id} part={current} project={project} />
        ) : waiting ? (
          <Skeleton className="h-24" aria-label="Loading the project's settings" />
        ) : (
          nav
        )
      ) : (
        // The padding keeps focus rings inside each scroller's clip, and on the right a switch's
        // or checkbox's wider touch area (12px), which would scroll the part sideways. The part's
        // foot keeps Settings' 1.25rem, which a customisation's sticky Save bar counts on.
        <div className="-mx-1 flex min-h-0 flex-1 gap-5">
          <div className="w-48 shrink-0 overflow-y-auto p-1">{nav}</div>
          <div
            data-project-part-scroll
            className="min-w-0 flex-1 overflow-y-auto pt-1 pr-3 pb-5 pl-1"
          >
            {current ? (
              <PartView key={current.id} part={current} project={project} />
            ) : waiting || forms.status === "loading" ? (
              <Skeleton className="h-24" aria-label="Loading the project's settings" />
            ) : (
              <Nothing
                heading="Nothing to set here"
                line="None of the features you run has settings for a project. Turn one on under Features."
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Which project, in a picker that keeps the part shown, and on a phone the way back. */
function ProjectBar(props: {
  project: string;
  name: string;
  detail?: string;
  choices: Choice[];
  back?: { label: string; run: () => void };
  onSwitch: (project: string) => void;
}) {
  const { project, name, detail, choices, back, onSwitch } = props;
  const listed = choices.some((c) => c.id === project);
  return (
    // Stays in view while the part scrolls (the negative margin and the padding cover the
    // scroll area's own top padding).
    <div className="sticky -top-5 z-20 -mt-5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-background pt-5 pb-3">
      {back && (
        <Button variant="ghost" size="sm" className="-ml-2 shrink-0" onClick={back.run}>
          <ArrowLeftIcon />
          <span className="max-w-48 truncate">{back.label}</span>
        </Button>
      )}
      <Select value={project} onValueChange={onSwitch}>
        <SelectTrigger aria-label="Project" className="max-w-72 min-w-40">
          <SelectValue>
            <span className="truncate font-medium">{name}</span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {!listed && <SelectItem value={project}>{name}</SelectItem>}
          {choices.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {detail && (
        <span
          className="hidden min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground @md:block"
          title={detail}
        >
          {detail}
        </span>
      )}
    </div>
  );
}

/** The project's parts in their groups; the arrow keys move between them. */
function PartsNav(props: {
  groups: [string, ProjectPart[]][];
  current: string | undefined;
  narrow: boolean;
  forms: Loaded;
  onChoose: (id: string) => void;
  onRetry: () => void;
}) {
  const { groups, current, narrow, forms, onChoose, onRetry } = props;
  const id = useId();
  return (
    <nav
      aria-label="Project settings"
      className="flex flex-col gap-4"
      onKeyDown={(event) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (!step) return;
        const all = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-project-part]")];
        const at = all.indexOf(document.activeElement as HTMLElement);
        if (at < 0) return;
        event.preventDefault();
        all[(at + step + all.length) % all.length]?.focus();
      }}
    >
      {groups.map(([group, list], g) => (
        <div
          key={group}
          role="group"
          aria-labelledby={`${id}-${g}`}
          className="flex flex-col gap-1"
        >
          <p
            id={`${id}-${g}`}
            className="px-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"
          >
            {group}
          </p>
          <ul className="flex flex-col gap-0.5">
            {list.map(({ id: part, title: label, icon: Icon }) => (
              <li key={part}>
                <Button
                  variant="ghost"
                  size={narrow ? "default" : "sm"}
                  data-project-part={part}
                  aria-current={part === current ? "page" : undefined}
                  className={cn(
                    "w-full justify-start gap-2 font-normal",
                    part === current && "bg-accent font-medium text-accent-foreground",
                  )}
                  onClick={() => onChoose(part)}
                >
                  {Icon ? <Icon className="text-muted-foreground" /> : null}
                  <span className="min-w-0 flex-1 truncate text-start" title={label}>
                    {label}
                  </span>
                  {narrow && <ChevronRightIcon className="text-muted-foreground" />}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {forms.status === "loading" && (
        <Skeleton className="h-16" aria-label="Loading customisations" />
      )}
      {forms.status === "error" && (
        <Alert variant="destructive">
          <AlertTitle>Can't load the customisations</AlertTitle>
          <AlertDescription>
            <p>{forms.message}</p>
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RotateCwIcon />
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}
    </nav>
  );
}

function PartView({ part, project }: { part: ProjectPart; project: string }) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-project-part-shown={part.id}
      // A readable measure on a wide screen (T-110).
      className="flex max-w-5xl flex-col gap-3"
    >
      <h4 id={id} className="text-sm font-medium">
        {part.title}
      </h4>
      {part.render(project)}
    </section>
  );
}
