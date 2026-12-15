// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vite-plus/test";
import { DEFAULT_APPEARANCE } from "../appearance/document.ts";
import {
  APPEARANCE_ELEMENT_ID,
  appearanceVersion,
  applyAppearance,
  startAppearance,
} from "./appearance.ts";

afterEach(() => {
  document.head.innerHTML = "";
  document.documentElement.className = "";
  document.documentElement.removeAttribute("style");
});

describe("the appearance in a window", () => {
  it("takes the mode the head's stylesheet names before the first render", () => {
    document.documentElement.style.setProperty("--dh-mode", "dark");
    startAppearance();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("puts a change's CSS in place of the head's link, sets the mode and counts it", () => {
    const link = document.createElement("link");
    link.id = APPEARANCE_ELEMENT_ID;
    link.rel = "stylesheet";
    document.head.append(link);
    const before = appearanceVersion.get();
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: "dark", radius: 0.25 });
    const style = document.getElementById(APPEARANCE_ELEMENT_ID)!;
    expect(style.tagName).toBe("STYLE");
    expect(style.textContent).toContain("--radius: 0.25rem;");
    expect(document.querySelectorAll(`#${APPEARANCE_ELEMENT_ID}`)).toHaveLength(1);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(appearanceVersion.get()).toBe(before + 1);

    applyAppearance({ ...DEFAULT_APPEARANCE, mode: "light" });
    expect(document.getElementById(APPEARANCE_ELEMENT_ID)!.textContent).not.toContain(
      "--radius: 0.25rem",
    );
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
