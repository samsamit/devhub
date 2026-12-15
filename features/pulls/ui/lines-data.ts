// What the `pr` chip and the `pulls.lines` view read (code-references.md): the person's
// projects (a link names one by name or id), and one file of a PR at a commit
// (`pulls.fileAt`). Nothing is kept past a view: the commit's file is kept by the server.

import { callVerb, errorText, useItem } from "@dev-hub/core/client";
import { useEffect, useState } from "react";
import type { z } from "zod";
import type { FileAtSchema } from "../contract.ts";
import { statusStore } from "./data.ts";

export type FileAt = z.infer<typeof FileAtSchema>;

export type ProjectRef = { id: string; name: string };

let asked: Promise<ProjectRef[]> | null = null;
/** The projects as last loaded, for code that can't wait (a chip's pick). */
let loaded: ProjectRef[] = [];

/** The project a name or an id stands for, among those loaded; null when none (or not loaded yet). */
export function knownProject(named: string | undefined): ProjectRef | null {
  if (!named) return null;
  const lower = named.toLowerCase();
  return (
    loaded.find((p) => p.id === named) ?? loaded.find((p) => p.name.toLowerCase() === lower) ?? null
  );
}
/** The person's projects, asked once (a failed ask is asked again next time). */
export function loadProjects(): Promise<ProjectRef[]> {
  asked ??= callVerb<{ projects: { id: string; name?: string }[] }>("projects.list", {
    includeHidden: true,
  }).then(
    ({ projects }) => {
      loaded = projects.map((p) => ({ id: p.id, name: p.name ?? p.id }));
      return loaded;
    },
    () => {
      asked = null;
      return [];
    },
  );
  return asked;
}

/** For tests: asks again. */
export const forgetProjects = () => {
  asked = null;
  loaded = [];
};

/**
 * The project a mention names (an id or a name) or the chat's own: undefined while the
 * projects load, null when there is none.
 */
export function useProjectRef(
  named: string | undefined,
  scope: string | undefined,
): ProjectRef | null | undefined {
  const [projects, setProjects] = useState<ProjectRef[]>();
  useEffect(() => {
    let live = true;
    void loadProjects().then((all) => live && setProjects(all));
    return () => {
      live = false;
    };
  }, []);
  if (!projects) return undefined;
  if (named) {
    const lower = named.toLowerCase();
    return (
      projects.find((p) => p.id === named) ??
      projects.find((p) => p.name.toLowerCase() === lower) ??
      null
    );
  }
  return (scope && projects.find((p) => p.id === scope)) || null;
}

/** The GitHub repo a project pushes to, as pulls' poll knows it. */
export const useRepoOf = (projectId: string): string | null =>
  useItem(statusStore, projectId, (s) => s?.repo ?? null) ?? null;

export type FileAtState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; value: FileAt };

/** One file of a PR at a commit, read again when what is asked changes. */
export function useFileAt(ask: {
  project: string;
  number: number;
  path: string;
  side: "head" | "base";
  commit?: string;
}): FileAtState & { retry: () => void } {
  const { project, number, path, side, commit } = ask;
  const [state, setState] = useState<FileAtState>({ state: "loading" });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ state: "loading" });
    callVerb<FileAt>("pulls.fileAt", {
      projectId: project,
      number,
      path,
      side,
      ...(commit ? { commit } : {}),
    }).then(
      (value) => live && setState({ state: "ready", value }),
      (error: unknown) => live && setState({ state: "error", message: errorText(error) }),
    );
    return () => {
      live = false;
    };
  }, [project, number, path, side, commit, tries]);
  return { ...state, retry: () => setTries((n) => n + 1) };
}
