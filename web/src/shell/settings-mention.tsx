// The shell's own live mention (docs/specs/mentions.md 3): a Settings path
// such as "Settings → Projects → dev-hub → Sidebar filter", in text or as
// `devhub:settings/Projects/dev-hub/Sidebar%20filter`. Its chip says where it
// goes and opens Settings there: the page by its title, and after Projects or
// Project settings the project by its name and the part by its title (a
// feature's part, or a customisation's label), on the Project settings page. The shell knows no feature: projects come from
// the sidebar tree's roots, parts from what features register.

import {
  SETTINGS_PROJECT_SETTINGS,
  SETTINGS_PROJECTS,
  createTreeStore,
  loadCustomisations,
  matchAll,
  openSettings,
  parseTreeKey,
  projectSettingsItem,
  type MentionFinder,
  type MentionKind,
  type MentionProps,
  type SettingsPage,
} from "@dev-hub/core/client";
import { MentionChip } from "@dev-hub/core/ui";
import { SettingsIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { shellUi, useShellUi } from "../features.ts";
import { settingsPages } from "./Settings.tsx";

const ARROW = String.raw`\s*(?:→|->|›|>)\s*`;
const SEGMENT = String.raw`[\p{L}\p{N}][\p{L}\p{N}_.'&-]*(?: [\p{L}\p{N}][\p{L}\p{N}_.'&-]*){0,4}`;
const PATH = new RegExp(String.raw`\bSettings((?:${ARROW}${SEGMENT})+)`, "gu");
/** Words that end a Settings path written in a sentence ("… → Ticket card to turn it on"). */
const STOP = new Set(["to", "for", "and", "or", "then", "so", "if", "when", "where", "with"]);
/** The pages a project's name may follow: the list, and one project's settings (T-18). */
const PROJECT_PAGES = new Set([SETTINGS_PROJECTS, SETTINGS_PROJECT_SETTINGS]);

const norm = (s: string) => s.trim().toLowerCase();

/** The segments after "Settings", each cut at a word that ends the path in a sentence. */
export function settingsSegments(path: string): string[] {
  const parts = path
    .split(/\s*(?:→|->|›|>|\/)\s*/u)
    // A sentence's full stop or a quote after the last part isn't part of it.
    .map((s) => s.trim().replace(/[.'&-]+$/u, ""))
    .filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    const words = part.split(" ");
    const stop = words.findIndex((w, i) => i > 0 && STOP.has(w.toLowerCase()));
    out.push((stop < 0 ? words : words.slice(0, stop)).join(" "));
    if (stop >= 0) break;
  }
  return out;
}

/** The page a path's first segment names, by its title. */
export function pageOf(segment: string | undefined, pages: readonly SettingsPage[]) {
  if (!segment) return undefined;
  return pages.find((p) => norm(p.title) === norm(segment));
}

/** Finds "Settings → <a page's title> → …" in text; the target is the segments joined by " → ". */
export function settingsFinder(pages: () => readonly SettingsPage[]): MentionFinder {
  return (text) =>
    matchAll(text, PATH, (m) => {
      const segments = settingsSegments(m[1]!);
      if (!pageOf(segments[0], pages())) return null;
      // The match ends with the last segment kept (a stop word cuts the rest).
      const last = segments.at(-1)!;
      const end = m[0].lastIndexOf(last) + last.length;
      return { target: segments.join(" → "), length: end };
    });
}

type Place = { page: string; item?: string; where: string[] };

/** Where a path goes, as far as it resolves: the page, then the project and part. */
export async function resolveSettings(
  segments: readonly string[],
  pages: readonly SettingsPage[],
  projects: readonly { id: string; label: string }[],
  parts: (project: string) => Promise<{ id: string; title: string }[]>,
): Promise<Place | null> {
  const page = pageOf(segments[0], pages);
  if (!page) return null;
  const where = [page.title];
  if (!PROJECT_PAGES.has(page.id) || !segments[1]) return { page: page.id, where };
  const project = projects.find((p) => norm(p.label) === norm(segments[1]!));
  if (!project) return { page: page.id, where };
  where.push(project.label);
  const part = segments[2]
    ? (await parts(project.id)).find((p) => norm(p.title) === norm(segments[2]!))
    : undefined;
  if (part) where.push(part.title);
  return {
    page: SETTINGS_PROJECT_SETTINGS,
    item: projectSettingsItem(project.id, part?.id),
    where,
  };
}

/** A project's parts by title: the features' own and its customisations (by their labels). */
async function partsOf(project: string): Promise<{ id: string; title: string }[]> {
  const own = shellUi.projectSettings.map((p) => ({ id: p.id, title: p.title }));
  const custom = await loadCustomisations(project).then(
    (items) => items.map((c) => ({ id: `${c.feature}.${c.name}`, title: c.label })),
    () => [],
  );
  return [...own, ...custom];
}

/** The projects the sidebar's tree has as roots, read as one text so only they re-render. */
function useProjects(): { id: string; label: string }[] {
  const { sources } = useShellUi().tree;
  const store = useMemo(() => createTreeStore(sources), [sources]);
  useEffect(() => store.start(), [store]);
  const read = useCallback(() => {
    const shape = store.getState();
    return JSON.stringify(
      shape.roots.flatMap((key) => {
        const ref = parseTreeKey(key);
        return ref?.kind === "project"
          ? [{ id: ref.id, label: shape.nodes.get(key)?.label ?? ref.id }]
          : [];
      }),
    );
  }, [store]);
  const text = useSyncExternalStore(store.subscribe, read, read);
  return useMemo(() => JSON.parse(text) as { id: string; label: string }[], [text]);
}

function SettingsChip({ target, label, exact }: MentionProps) {
  const pages = settingsPages(useShellUi().settings);
  const projects = useProjects();
  const segments = settingsSegments(target);
  const page = pageOf(segments[0], pages);
  if (!page) return exact ? <>{label ?? target}</> : <>{label}</>;
  const path = ["Settings", ...segments].join(" → ");
  const open = () =>
    void resolveSettings(segments, pages, projects, partsOf).then(
      (place) => place && openSettings(place.page, place.item),
    );
  return (
    <MentionChip
      icon={SettingsIcon}
      label={label ?? path}
      title={path}
      detail={`Opens this in Settings, on the ${
        PROJECT_PAGES.has(page.id) && segments.length > 1 ? "Project settings" : page.title
      } page.`}
      onOpen={open}
      openLabel={`Open ${path}`}
    />
  );
}

/** The shell's mention kinds, published with the features' (features.ts). */
export const shellMentions: MentionKind[] = [
  {
    kind: "settings",
    find: settingsFinder(() => settingsPages(shellUi.settings)),
    Chip: SettingsChip,
  },
];
