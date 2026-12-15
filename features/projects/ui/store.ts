import { createItemStore } from "@dev-hub/core/client";
import type { Project } from "../project.ts";
import { applyProjectsEvent } from "./apply.ts";

/** The page's projects, per item; filled by `projects.list`, kept live by events. */
export const projectsStore = createItemStore<Project>({ apply: applyProjectsEvent });
