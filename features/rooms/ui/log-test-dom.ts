// happy-dom does no layout: gives a log a box and every row a height. The box is
// tall unless a test sets `layout.pane`, so the virtualizer mounts every row.

import { afterEach, beforeEach } from "vite-plus/test";

const TALL = { pane: 100_000, row: 40, long: 40 };
/**
 * The log's height, each row's (and request's) and that of a row that says "long
 * answer", in px; back to tall after every test.
 */
export const layout = { ...TALL };

const isLog = (el: Element) => el.getAttribute("role") === "log";
const asks = (el: Element) => el.querySelectorAll("[data-ask]").length;
const px = (value: string) => parseFloat(value) || 0;
const footHeight = (foot: HTMLElement) =>
  Math.max(px(foot.style.minHeight), px(foot.style.paddingTop) + asks(foot) * layout.row);
const heightOf = (el: Element) =>
  isLog(el)
    ? layout.pane
    : el.hasAttribute("data-log-foot")
      ? footHeight(el as HTMLElement)
      : el.textContent!.includes("long answer")
        ? layout.long
        : layout.row;

export function withLayout() {
  const sizes = {
    offsetHeight: heightOf,
    clientHeight: heightOf,
    // The log's content is as tall as the virtualizer makes it, with the requests under it.
    scrollHeight: (el: Element) =>
      isLog(el)
        ? Math.max(
            layout.pane,
            px((el.firstElementChild as HTMLElement).style.height) +
              (el.lastElementChild!.hasAttribute("data-log-foot")
                ? footHeight(el.lastElementChild as HTMLElement)
                : 0),
          )
        : layout.row,
  };
  const saved = [...Object.keys(sizes), "scrollTop"].map(
    (key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const,
  );
  const rect = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect")!;
  beforeEach(() => {
    for (const [key, of] of Object.entries(sizes)) {
      Object.defineProperty(HTMLElement.prototype, key, {
        configurable: true,
        get(this: Element) {
          return of(this);
        },
      });
    }
    // A browser never scrolls past the end.
    const tops = new WeakMap<Element, number>();
    Object.defineProperty(HTMLElement.prototype, "scrollTop", {
      configurable: true,
      get(this: Element) {
        const most = Math.max(0, this.scrollHeight - this.clientHeight);
        return Math.min(tops.get(this) ?? 0, most);
      },
      set(this: Element, top: number) {
        const most = Math.max(0, this.scrollHeight - this.clientHeight);
        tops.set(this, Math.min(Math.max(0, top), most));
      },
    });
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const height = heightOf(this);
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 800,
        bottom: height,
        width: 800,
        height,
      } as DOMRect;
    };
  });
  afterEach(() => {
    Object.assign(layout, TALL);
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
    }
    Object.defineProperty(Element.prototype, "getBoundingClientRect", rect);
  });
}
