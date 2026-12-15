// @vitest-environment happy-dom
// The shell's Settings-path mention (docs/specs/mentions.md 3).

import {
  SETTINGS_PROJECT_SETTINGS,
  SETTINGS_PROJECTS,
  projectSettingsItem,
  type SettingsPage,
} from "@dev-hub/core/client";
import { describe, expect, it, vi } from "vite-plus/test";
import { resolveSettings, settingsFinder, settingsSegments } from "./settings-mention.tsx";

const Page = () => null;
const pages: SettingsPage[] = [
  { id: "hub.features", title: "Features", description: "", group: "General", Page },
  { id: SETTINGS_PROJECTS, title: "Projects", description: "", group: "Work", Page },
  {
    id: SETTINGS_PROJECT_SETTINGS,
    title: "Project settings",
    description: "",
    group: "Work",
    Page,
  },
  { id: "schedules", title: "Schedules", description: "", group: "Work", Page },
];

describe("Settings paths in text", () => {
  const find = settingsFinder(() => pages);

  it("finds a path that starts at a known page, cut where the sentence goes on", () => {
    const text = "Turn it on in Settings → Projects → dev-hub → Sidebar filter to see it.";
    const [m] = find(text, {});
    expect(m?.target).toBe("Projects → dev-hub → Sidebar filter");
    expect(text.slice(m!.index, m!.index + m!.length)).toBe(
      "Settings → Projects → dev-hub → Sidebar filter",
    );
  });

  it("takes > and -> as arrows, and stops at punctuation", () => {
    expect(find("See Settings > Schedules.", {})[0]?.target).toBe("Schedules");
    expect(find("Settings -> Features, then", {})[0]?.target).toBe("Features");
  });

  it("ignores a path whose first part is no page", () => {
    expect(find("Settings → Wallpaper → Blue", {})).toEqual([]);
    expect(find("the Settings page", {})).toEqual([]);
  });

  it("splits a link's target at slashes", () => {
    expect(settingsSegments("Projects/billing-api/Ticket card")).toEqual([
      "Projects",
      "billing-api",
      "Ticket card",
    ]);
  });
});

describe("resolveSettings", () => {
  const projects = [{ id: "p1", label: "dev-hub" }];
  const parts = async () => [{ id: "tickets.sidebar-filter", title: "Sidebar filter" }];

  it("opens a project's part on the Project settings page", async () => {
    expect(
      await resolveSettings(["Projects", "dev-hub", "Sidebar filter"], pages, projects, parts),
    ).toEqual({
      page: SETTINGS_PROJECT_SETTINGS,
      item: projectSettingsItem("p1", "tickets.sidebar-filter"),
      where: ["Projects", "dev-hub", "Sidebar filter"],
    });
  });

  it("takes the Project settings page's own name the same way", async () => {
    const place = await resolveSettings(["Project settings", "DEV-HUB"], pages, projects, parts);
    expect(place).toMatchObject({
      page: SETTINGS_PROJECT_SETTINGS,
      item: projectSettingsItem("p1"),
    });
  });

  it("goes as deep as it resolves", async () => {
    expect(await resolveSettings(["Projects", "nope"], pages, projects, parts)).toEqual({
      page: SETTINGS_PROJECTS,
      where: ["Projects"],
    });
    expect(await resolveSettings(["Schedules", "x"], pages, projects, parts)).toEqual({
      page: "schedules",
      where: ["Schedules"],
    });
    expect(await resolveSettings(["Nope"], pages, projects, parts)).toBeNull();
  });
});

describe("the Settings chip", () => {
  it("opens Settings at the page a path in text names", async () => {
    const { render, screen, fireEvent, cleanup } = await import("@testing-library/react");
    const { Markdown } = await import("@dev-hub/core/ui");
    const { closeSettings, getSettings, setMentions } = await import("@dev-hub/core/client");
    const { shellMentions } = await import("./settings-mention.tsx");
    setMentions(shellMentions);
    render(<Markdown text="Turn them on in Settings → Features, then reload." />);
    fireEvent.click(screen.getByRole("button", { name: "Open Settings → Features" }));
    await vi.waitFor(() =>
      expect(getSettings()).toMatchObject({ open: true, page: "hub.features" }),
    );
    expect(screen.queryByRole("button", { name: /Wallpaper/ })).toBeNull();
    closeSettings({ discard: true });
    setMentions([]);
    cleanup();
  });
});
