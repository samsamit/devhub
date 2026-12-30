// @vitest-environment happy-dom
// The page's frame (ADR 0003): sandboxed with allow-scripts alone, heard only
// from its own window with this render's token, and put back with fresh
// randoms when it navigates away, until it stops drawing a page that keeps trying.

import { appearanceVersion } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { PageFrame } from "./PageFrame.tsx";

afterEach(cleanup);

function setup(html = "<h1>Plan</h1>") {
  const onEscape = vi.fn();
  const onAnchor = vi.fn();
  const draw = (page: string) => (
    <PageFrame html={page} title="Plan" onAnchor={onAnchor} onEscape={onEscape} />
  );
  const view = render(draw(html));
  const frame = () => view.container.querySelector("iframe");
  const token = () => /dh: "([0-9a-f]+)"/.exec(frame()!.getAttribute("srcdoc") ?? "")?.[1];
  const post = (data: Record<string, unknown>) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { dh: token(), ...data },
          source: frame()!.contentWindow as Window,
        }),
      );
    });
  return {
    onEscape,
    onAnchor,
    frame,
    token,
    post,
    rerender: (p: string) => view.rerender(draw(p)),
  };
}

describe("PageFrame", () => {
  it("draws the page sandboxed with allow-scripts alone, no referrer and no permissions", () => {
    const { frame } = setup();
    expect(frame()!.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame()!.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame()!.getAttribute("allow")).toBe("");
    expect(frame()!.getAttribute("srcdoc")).toContain("<h1>Plan</h1>");
  });

  it("loads a page's stored files from dev-hub's localhost files route, and admits only that", () => {
    const url = "/api/files/11111111-1111-1111-1111-111111111111";
    const view = render(
      <PageFrame
        html={'<video controls src="files/demo.webm"></video>'}
        title="Plan"
        files={[{ name: "demo.webm", url }]}
        onAnchor={() => {}}
        onEscape={() => {}}
      />,
    );
    const doc = view.container.querySelector("iframe")!.getAttribute("srcdoc")!;
    const base = /src="(http:\/\/localhost:\d+)\/api\/files\/1{8}-/.exec(doc)?.[1];
    expect(base).toBeTruthy();
    expect(doc).toContain(`media-src ${base}/api/files/`);
    // A page without files keeps the closed policy.
    const plain = setup();
    expect(plain.frame()!.getAttribute("srcdoc")).toContain("media-src 'none'");
  });

  it("hears its own frame with the render's token, and nothing else", () => {
    const { frame, token, onAnchor } = setup();
    const post = (data: unknown, source: unknown) =>
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data, source: source as Window }));
      });
    post({ dh: token(), type: "height", height: 900 }, frame()!.contentWindow);
    expect(frame()!.style.height).toBe("900px");
    post({ dh: token(), type: "height", height: 50 }, window);
    post({ dh: "0".repeat(32), type: "height", height: 50 }, frame()!.contentWindow);
    expect(frame()!.style.height).toBe("900px");
    post({ dh: token(), type: "anchor", top: 120 }, frame()!.contentWindow);
    expect(onAnchor).toHaveBeenCalledWith(120);
  });

  it("puts the page back with new randoms when it navigates, and stops after three tries", () => {
    const { frame, token, onEscape } = setup();
    fireEvent.load(frame()!); // its own first load
    expect(onEscape).not.toHaveBeenCalled();
    const first = token();
    fireEvent.load(frame()!); // a load dev-hub didn't start
    expect(onEscape).toHaveBeenLastCalledWith(false);
    expect(token()).not.toBe(first);
    fireEvent.load(frame()!);
    fireEvent.load(frame()!);
    fireEvent.load(frame()!);
    fireEvent.load(frame()!);
    expect(onEscape).toHaveBeenLastCalledWith(true);
    expect(frame()).toBeNull();
  });
});

describe("PageFrame's links, leaving and theme", () => {
  it("opens an outside link in a new tab without opener or referrer, and nothing else", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { post } = setup();
    post({ type: "link", url: "https://example.com/spec" });
    expect(open).toHaveBeenCalledWith("https://example.com/spec", "_blank", "noopener,noreferrer");
    open.mockClear();
    post({ type: "link", url: "javascript:alert(1)" });
    post({ type: "link", url: `${window.location.origin}/api/verbs` });
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("draws the page again at once when it says it is being left", () => {
    const { post, token, onEscape } = setup();
    const first = token();
    post({ type: "leaving" });
    expect(onEscape).toHaveBeenCalledWith(false);
    expect(token()).not.toBe(first);
  });

  it("ignores the leaving of a render it replaced itself", () => {
    const { frame, token, onEscape, rerender } = setup();
    const old = token();
    rerender("<h1>Plan, revised</h1>");
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { dh: old, type: "leaving" },
          source: frame()!.contentWindow as Window,
        }),
      );
    });
    expect(onEscape).not.toHaveBeenCalled();
  });

  it("draws a new version again after it stopped showing one that kept leaving", () => {
    const { post, frame, onEscape, rerender } = setup();
    post({ type: "leaving" });
    post({ type: "leaving" });
    post({ type: "leaving" });
    expect(onEscape).toHaveBeenLastCalledWith(true);
    expect(frame()).toBeNull();
    rerender("<h1>Fixed</h1>");
    expect(frame()!.getAttribute("srcdoc")).toContain("<h1>Fixed</h1>");
  });

  it("draws the page again in the new tokens when an appearance applies", async () => {
    const { frame } = setup();
    document.documentElement.style.setProperty("--primary", "oklch(0.5 0.2 260)");
    expect(frame()!.getAttribute("srcdoc")).not.toContain("oklch(0.5 0.2 260)");
    await act(async () => {
      appearanceVersion.set(appearanceVersion.get() + 1);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(frame()!.getAttribute("srcdoc")).toContain("--primary: oklch(0.5 0.2 260);");
    document.documentElement.style.removeProperty("--primary");
  });

  it("waits for a bundled font the app uses, then draws once with it embedded", async () => {
    document.documentElement.style.setProperty("--font-sans", '"dev-hub Inter", sans-serif');
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([119, 79, 70, 50]))),
    );
    const { frame } = setup();
    expect(frame()).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    const doc = frame()!.getAttribute("srcdoc")!;
    expect(doc).toContain(
      '@font-face { font-family: "dev-hub Inter"; src: url(data:font/woff2;base64,d09GMg==)',
    );
    document.documentElement.style.removeProperty("--font-sans");
    vi.unstubAllGlobals();
  });

  it("draws without a bundled font its fetch can't get", async () => {
    // A font no other test fetched: the cache is per page load.
    document.documentElement.style.setProperty(
      "--font-mono",
      '"dev-hub JetBrains Mono", monospace',
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );
    try {
      const { frame } = setup();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(frame()!.getAttribute("srcdoc")).not.toContain("@font-face");
    } finally {
      document.documentElement.style.removeProperty("--font-mono");
      vi.unstubAllGlobals();
    }
  });

  it("draws the page again in dark when the app turns dark", async () => {
    const { frame } = setup();
    expect(frame()!.getAttribute("srcdoc")).toContain("color-scheme: light");
    await act(async () => {
      document.documentElement.classList.add("dark");
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(frame()!.getAttribute("srcdoc")).toContain("color-scheme: dark");
    document.documentElement.classList.remove("dark");
  });
});
