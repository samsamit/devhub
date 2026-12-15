// Test helper: happy-dom does no layout, so the virtualized transcript would
// see a 0px viewport and render nothing. Give the viewport a tall box and
// every other element a small one, so all rows of a test transcript mount.

export function stubLayout(viewportHeight = 100_000, rowHeight = 40): () => void {
  const heightOf = (el: Element) =>
    el.hasAttribute("data-chat-viewport") ? viewportHeight : rowHeight;
  const sizes = {
    offsetHeight: [HTMLElement.prototype, heightOf],
    offsetWidth: [HTMLElement.prototype, () => 800],
    clientHeight: [HTMLElement.prototype, heightOf],
    clientWidth: [HTMLElement.prototype, () => 800],
  } as const;
  const originals = {
    rect: Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect")!,
    sizes: Object.entries(sizes).map(
      ([key, [proto]]) => [proto, key, Object.getOwnPropertyDescriptor(proto, key)] as const,
    ),
  };
  for (const [key, [proto, get]] of Object.entries(sizes)) {
    Object.defineProperty(proto, key, {
      configurable: true,
      get(this: Element) {
        return get(this);
      },
    });
  }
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
      toJSON: () => ({}),
    } as DOMRect;
  };
  return () => {
    Object.defineProperty(Element.prototype, "getBoundingClientRect", originals.rect);
    for (const [proto, key, descriptor] of originals.sizes) {
      if (descriptor) Object.defineProperty(proto, key, descriptor);
      else Reflect.deleteProperty(proto, key);
    }
  };
}

/**
 * Test helper (T-35): a FormData that leaves each question's Other box out, as a
 * browser that doesn't re-associate the box with its form would. The questionnaire
 * adds the box to the form only once it is typed in, by changing its `form` and
 * `name` attributes. Returns the undo.
 */
export function leaveOtherBoxOutOfFormData(): () => void {
  const Original = globalThis.FormData;
  class WithoutOtherBox extends Original {
    constructor(form?: HTMLFormElement) {
      super(form);
      for (const box of form?.querySelectorAll<HTMLInputElement>(
        "[data-slot=questionnaire-input][name]",
      ) ?? []) {
        const kept = this.getAll(box.name).filter((v) => v !== box.value);
        this.delete(box.name);
        for (const v of kept) this.append(box.name, v);
      }
    }
  }
  globalThis.FormData = WithoutOtherBox;
  return () => {
    globalThis.FormData = Original;
  };
}
