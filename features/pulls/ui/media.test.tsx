// @vitest-environment happy-dom
// Media in a PR's text in the browser (pr-media.md 1, 6): the text rewrite, and GitHubText
// showing an image (full size on a click) and a video from pulls.media, a failure with its
// reason, and anything off the list as a link without a read.

import { upsert } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  fail: "",
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (name !== "pulls.media") return {};
      if (hub.fail) throw new Error(hub.fail);
      const video = input.url.endsWith(".mp4");
      return { type: video ? "video/mp4" : "image/png", size: 3, data: btoa("abc") };
    },
  };
});

// Media is read once it nears the view: at once, or (near.now false) when a test says so.
const near = vi.hoisted(() => ({ now: true, waiting: [] as (() => void)[] }));
vi.stubGlobal(
  "IntersectionObserver",
  class {
    seen: (e: { isIntersecting: boolean }[]) => void;
    constructor(seen: (e: { isIntersecting: boolean }[]) => void) {
      this.seen = seen;
    }
    observe() {
      if (near.now) this.seen([{ isIntersecting: true }]);
      else near.waiting.push(() => this.seen([{ isIntersecting: true }]));
    }
    disconnect() {}
  },
);

const { statusStore } = await import("./data.ts");
const { GitHubText } = await import("./parts.tsx");
const { WriteTarget } = await import("./writes.tsx");
const { mediaHints, withMedia } = await import("./media-text.ts");

const UP = "https://github.com/user-attachments/assets/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const MP4 = "https://github.com/acme/shop/raw/pr-media/walk.mp4";
/** A media URL of its own per test: the browser keeps what it read across tests. */
const own = (name: string) => `https://github.com/acme/shop/raw/pr-media/${name}`;
const revoked: string[] = [];

beforeAll(() => {
  let n = 0;
  URL.createObjectURL = () => `blob:media-${++n}`;
  URL.revokeObjectURL = (url) => void revoked.push(url);
  statusStore.reset(upsert(statusStore.getState(), "p1", { repo: "acme/shop" } as never));
});
afterEach(() => {
  cleanup();
  hub.calls = [];
  hub.fail = "";
  near.now = true;
  near.waiting = [];
});

describe("the text rewrite (pr-media.md 1)", () => {
  it.each([
    [
      "an <img> tag: src, alt and GitHub's size only",
      `<img width="640" height="360" alt="a [b]" src="${UP}" onerror="x()">`,
      `![a \\[b\\]](<${UP}> "640x360")`,
    ],
    [
      "single quotes, entities, the first src",
      `<img src='${UP}?a=1&amp;b=2' src="https://example.com/x.png" alt=Shot&#39;s>`,
      `![Shot's](<${UP}?a=1&b=2>)`,
    ],
    ["a <video> tag", `<video src="${MP4}" autoplay></video>`, `![](<${MP4}>)`],
    ["a line that is only a media URL", `  ${UP}  `, `  ![](<${UP}>)`],
    ["a line that is only <url>", `<${UP}>`, `![](<${UP}>)`],
    [
      "a link to a video: the link, then its player",
      `See [walk](${MP4}).`,
      `See [walk](${MP4}) ![walk](<${MP4}> "after-link").`,
    ],
    ["a URL off the list stays", "https://example.com/x.png", "https://example.com/x.png"],
    ["a link to an image stays a link", `[shot](${UP})`, `[shot](${UP})`],
    ["inline code is left", `\`<img src="${UP}">\``, `\`<img src="${UP}">\``],
    [
      "fenced code is left",
      `\`\`\`\n${UP}\n<img src="${UP}">\n\`\`\``,
      `\`\`\`\n${UP}\n<img src="${UP}">\n\`\`\``,
    ],
    [
      "a double-backtick span holding a single backtick is left",
      `\`\`a \` <img src="${UP}"> b\`\` ${UP}`,
      `\`\`a \` <img src="${UP}"> b\`\` ${UP}`,
    ],
    [
      "a fence marker with an info string doesn't close a fence",
      `\`\`\`\n\`\`\`js\n<img src="${UP}">\n\`\`\``,
      `\`\`\`\n\`\`\`js\n<img src="${UP}">\n\`\`\``,
    ],
    [
      "a ~~~ fence closed by a longer one is left",
      `~~~\n${UP}\n~~~~\n${UP}`,
      `~~~\n${UP}\n~~~~\n![](<${UP}>)`,
    ],
    [
      "an http <video> stays a tag (dropped)",
      '<video src="http://x/y.mp4"></video>',
      '<video src="http://x/y.mp4"></video>',
    ],
    [
      "an http <img> stays a tag (dropped)",
      '<img src="http://x/y.png">',
      '<img src="http://x/y.png">',
    ],
  ])("%s", (_, text, want) => {
    expect(withMedia(text)).toBe(want);
  });

  it("reads its own hints from a title, nothing from anyone else's", () => {
    expect(mediaHints("640x360 after-link")).toEqual({ width: 640, height: 360, afterLink: true });
    expect(mediaHints("A photo")).toEqual({ afterLink: false });
    // A height far out of proportion (a hostile 1x4000) holds no room.
    expect(mediaHints("1x4000")).toEqual({ width: 1, height: undefined, afterLink: false });
  });

  it("takes linear time on hostile text", () => {
    const n = 65_536;
    const t = performance.now();
    for (const text of [
      "[".repeat(n),
      `<img ${"a".repeat(n)}>`,
      "<img ".repeat(n / 5),
      "<video ".repeat(n / 7),
      "`` ` ".repeat(n / 5),
    ]) {
      withMedia(text);
    }
    // Quadratic work on 65k characters takes many seconds; linear work stays
    // well under this even on a busy 2-core CI runner (~550 ms seen there).
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

function show(text: string) {
  return render(
    <WriteTarget value={{ repo: "acme/shop", number: 7, refresh: () => {} }}>
      <GitHubText text={text} />
    </WriteTarget>,
  );
}

describe("GitHubText's media (pr-media.md 6)", () => {
  it("shows an image that opens full size, and a muted video that doesn't play by itself", async () => {
    const { container } = show(`<img alt="Home" src="${UP}">\n\nThe walk: [walk.mp4](${MP4})`);
    const open = await screen.findByRole("button", { name: "Home: open full size" });
    const video = container.querySelector("video")!;
    expect(video).not.toBeNull();
    expect(video.muted && video.controls && !video.autoplay).toBe(true);
    expect(video.getAttribute("src")).toMatch(/^blob:/);
    expect(hub.calls.map((c) => c.input)).toEqual([
      { projectId: "p1", number: 7, url: UP },
      { projectId: "p1", number: 7, url: MP4 },
    ]);
    fireEvent.click(open);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.querySelector("img")?.getAttribute("src")).toBe(
      open.querySelector("img")?.getAttribute("src"),
    );
  });

  it("says why one didn't show, links it, and offers Try again only when it may help", async () => {
    hub.fail = "GitHub couldn't be reached for it.";
    show(`![Flaky](${own("flaky.mp4")})`);
    expect(await screen.findByText(/couldn't be reached/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "open on GitHub" }).getAttribute("href")).toBe(
      own("flaky.mp4"),
    );
    hub.fail = "";
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(document.querySelector("video")).not.toBeNull());
    cleanup();
    hub.fail = "It's too large to show here (over 20 MB): open it on GitHub.";
    show(`![Big](${own("big.mp4")})`);
    expect(await screen.findByText(/too large/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("names no link again under the link a player follows", async () => {
    hub.fail = "GitHub has no such file (or the branch is gone).";
    const { container } = show(`The walk: [gone.mp4](${own("gone.mp4")})`);
    expect(await screen.findByText(/no such file/)).toBeTruthy();
    expect(container.querySelectorAll("a")).toHaveLength(1);
  });

  it("reads only once it nears the view, holding GitHub's size meanwhile", async () => {
    near.now = false;
    show(`<img width="320" height="180" alt="Later" src="${own("later.png")}">`);
    const box = screen.getByRole("img", { name: "Later, loading" });
    expect(box.style.aspectRatio).toBe("320 / 180");
    expect(hub.calls).toEqual([]);
    act(() => near.waiting.forEach((go) => go()));
    const img = (
      await screen.findByRole("button", { name: "Later: open full size" })
    ).querySelector("img")!;
    expect(img.style.width).toBe("320px");
    expect(hub.calls).toHaveLength(1);
  });

  it("says so when the browser can't show what was read", async () => {
    const { container } = show(`![Odd](${own("odd.png")})`);
    const button = await screen.findByRole("button", { name: "Odd: open full size" });
    fireEvent.error(button.querySelector("img")!);
    expect(await screen.findByText(/browser couldn't show it/)).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });

  it("reads a medium shown twice once, and revokes only those no part shows", async () => {
    const twice = own("twice.png");
    show(`![a](${twice})\n\n![b](${twice})`);
    await screen.findByRole("button", { name: "a: open full size" });
    await screen.findByRole("button", { name: "b: open full size" });
    expect(hub.calls.filter((c) => c.input.url === twice)).toHaveLength(1);
    const kept = screen
      .getByRole("button", { name: "a: open full size" })
      .querySelector("img")!.src;
    // 45 more, each shown and gone: the oldest unshown ones drop out, the shown one stays.
    for (let i = 0; i < 45; i++) {
      const r = render(
        <WriteTarget value={{ repo: "acme/shop", number: 7, refresh: () => {} }}>
          <GitHubText text={`![m${i}](${own(`many-${i}.png`)})`} />
        </WriteTarget>,
      );
      await screen.findByRole("button", { name: `m${i}: open full size` });
      r.unmount();
    }
    expect(revoked.length).toBeGreaterThan(0);
    expect(revoked).not.toContain(kept);
  });

  it("draws an image inside a link as the link's, no button of its own", async () => {
    const { container } = show(`[![Badge](${own("badge.png")})](https://example.com)`);
    await waitFor(() => expect(container.querySelector("a img")).not.toBeNull());
    expect(container.querySelector("a button")).toBeNull();
  });

  it("shows no medium outside a PR's page", () => {
    render(<GitHubText text={`![x](${own("nowhere.png")})`} />);
    expect(screen.getByText(/shows on a PR's own page/)).toBeTruthy();
    expect(hub.calls).toEqual([]);
  });

  it("keeps an image off the list as a link, reading nothing", () => {
    const { container } = show("![x](https://example.com/x.png)");
    expect(container.textContent).toContain("Image: x");
    expect(container.querySelector("img")).toBeNull();
    expect(hub.calls).toEqual([]);
  });
});
