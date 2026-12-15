// @vitest-environment happy-dom
// The HTML a page is drawn with keeps no way to move its frame by itself
// (ADR 0003): meta http-equiv (refresh) and base go; the content stays.

import { describe, expect, it } from "vite-plus/test";
import { withoutNavigation } from "./frame.ts";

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
