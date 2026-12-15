import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * A page's one column, centred in a wide pane and full width in a narrow one, at the shared
 * content width (`max-w-content`, core/ui/theme.css). Every tab of the ticket page stands in
 * it, whichever feature draws it (T-77); the page's header and tab bar stay left (T-80).
 */
export const PAGE_COLUMN = "mx-auto w-full max-w-content";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
