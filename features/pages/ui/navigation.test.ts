// @vitest-environment happy-dom
// The HTML a page is drawn with keeps no way to move its frame by itself
// (ADR 0003): meta http-equiv (refresh) and base go; the content stays.

import { describe, expect, it } from "vite-plus/test";
import { filesBase, withoutNavigation } from "./frame.ts";

describe("withoutNavigation", () => {
  it("drops meta http-equiv and base, wherever and however they are written", () => {
    const html =
      '<p>keep</p><meta http-equiv="refresh" content="0;url=https://evil.example">' +
      '<META HTTP-EQUIV="Refresh" CONTENT="1"><base href="https://evil.example/">' +
      '<div><meta http-equiv="re&#102;resh" content="0"></div>' +
      '<html><head><meta http-equiv="refresh" content="0"><base href="x"></head></html>';
    const out = withoutNavigation(html);
    expect(out.toLowerCase()).not.toContain("http-equiv");
    expect(out.toLowerCase()).not.toContain("<base");
    expect(out).toContain("<p>keep</p>");
  });

  // DOMParser reads noscript's content as markup (scripting off), the frame
  // as text (scripting on): the meta hidden in this style text would come
  // alive in the frame. noscript goes whole.
  it("drops noscript, which the frame would read differently", () => {
    const html =
      '<p>keep</p><noscript><style></noscript><meta http-equiv="refresh" ' +
      'content="0;url=https://evil.example"></style></noscript>';
    const out = withoutNavigation(html);
    expect(out.toLowerCase()).not.toContain("noscript");
    expect(out).not.toContain("evil.example");
    expect(out).toContain("<p>keep</p>");
  });

  it("keeps the page's content and styles", () => {
    const html =
      '<style>.x{color:red}</style><h1 class="x">Title</h1><svg viewBox="0 0 1 1"></svg>';
    const out = withoutNavigation(html);
    expect(out).toContain("<style>.x{color:red}</style>");
    expect(out).toContain('<h1 class="x">Title</h1>');
    expect(out).toContain("<svg");
  });
});

describe("withoutNavigation, resolving a page's files (T-98)", () => {
  const files = [
    { name: "demo.webm", url: "/api/files/11111111-1111-1111-1111-111111111111" },
    { name: "shot.png", url: "/api/files/22222222-2222-2222-2222-222222222222" },
  ];
  const base = "http://localhost:5280";
  const resolve = (html: string) => withoutNavigation(html, { files, filesBase: base });

  it("points src and poster at files/<name> to the stored file on dev-hub's own address", () => {
    const out = resolve(
      '<video controls src="files/demo.webm" poster="./files/shot.png"></video>' +
        '<img src="files/shot.png" alt="a shot"><video><source src="files/demo.webm"></video>',
    );
    expect(out).toContain(`src="${base}${files[0]!.url}"`);
    expect(out).toContain(`poster="${base}${files[1]!.url}"`);
    expect(out).toContain(`<img src="${base}${files[1]!.url}" alt="a shot">`);
    expect(out).toContain(`<source src="${base}${files[0]!.url}">`);
  });

  it("says so where the page refers to a file it doesn't have, and leaves other references as written", () => {
    const out = resolve(
      '<p>a</p><img src="files/missing.png" alt="x"><video controls poster="files/gone.png" src="files/demo.webm"></video>' +
        '<a href="files/demo.webm">x</a><img src="https://acme.example/files/shot.png">',
    );
    expect(out).not.toContain('files/missing.png"');
    expect(out).toContain('<p class="warn">files/missing.png isn\'t attached to this page.</p>');
    expect(out).not.toContain("poster=");
    expect(out).toContain('href="files/demo.webm"');
    expect(out).toContain('src="https://acme.example/files/shot.png"');
    // Without dev-hub's address (not over http), references stay as written.
    expect(withoutNavigation('<img src="files/shot.png">', { files })).toContain(
      'src="files/shot.png"',
    );
  });

  it("gives every player controls but a muted autoplay, so none is left unplayable", () => {
    const doc = new DOMParser().parseFromString(
      resolve('<video id="a" src="files/demo.webm"></video><video id="b" autoplay muted></video>'),
      "text/html",
    );
    expect(doc.querySelector("#a")!.hasAttribute("controls")).toBe(true);
    expect(doc.querySelector("#b")!.hasAttribute("controls")).toBe(false);
  });

  it("makes a declarative shadow root inert, so nothing in it escapes these rules", () => {
    const out = resolve(
      '<div><template shadowrootmode="open"><video autoplay src="files/demo.webm"></video></template></div>',
    );
    expect(out).not.toMatch(/shadowroot/i);
  });

  it("keeps autoplay only on a muted player: no sound starts by itself", () => {
    const out = resolve(
      '<video id="a" autoplay src="files/demo.webm"></video><video id="b" autoplay muted></video><audio autoplay></audio>',
    );
    const doc = new DOMParser().parseFromString(out, "text/html");
    expect(doc.querySelector("#a")!.hasAttribute("autoplay")).toBe(false);
    expect(doc.querySelector("#a")!.hasAttribute("controls")).toBe(true);
    expect(doc.querySelector("#b")!.hasAttribute("autoplay")).toBe(true);
    expect(doc.querySelector("audio")!.hasAttribute("autoplay")).toBe(false);
  });
});

describe("filesBase", () => {
  it.each([
    [{ port: "5280", protocol: "http:" }, "http://localhost:5280"],
    [{ port: "", protocol: "http:" }, "http://localhost:80"],
    // Over https the frame would load http (mixed content): no files then.
    [{ port: "", protocol: "https:" }, undefined],
    [{ port: "5280", protocol: "https:" }, undefined],
  ])("%j is %s", (location, want) => {
    expect(filesBase(location)).toBe(want);
  });
});
