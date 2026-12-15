import { useSyncExternalStore } from "react";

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
