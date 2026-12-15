/** A header button's word: only for screen readers in a narrow pane, where the icon stays. */
export const Word = ({ children }: { children: string }) => (
  <span className="sr-only @lg/header:not-sr-only">{children}</span>
);
