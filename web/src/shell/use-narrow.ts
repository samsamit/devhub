import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";

// Below Tailwind's `md` breakpoint the shell drops the resizable panels.
const query = "(max-width: 767px)";

const subscribe = (onChange: () => void) => {
  const list = matchMedia(query);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
};
const read = () => matchMedia(query).matches;

export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}

/**
 * Whether the element is narrower than `min` px: a box inside a dialog or pane, whose
 * width is not the window's (Settings' page beside its own list, T-110). `null` until it is
 * measured (before the first paint), so a caller can hold back what only one layout shows.
 * An element not laid out (width 0) is taken as wide; a phone is always narrow.
 */
export function useNarrowBox(box: RefObject<HTMLElement | null>, min: number): boolean | null {
  const phone = useNarrow();
  const [narrow, setNarrow] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // A boolean, so a resize that keeps the layout renders nothing.
    const read = () => setNarrow(el.clientWidth > 0 && el.clientWidth < min);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [box, min]);
  return phone || narrow;
}
