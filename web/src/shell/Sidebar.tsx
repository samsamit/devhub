// The left panel's content: a top area without headers (the features' top
// rows in order, e.g. a search field, what needs the user, a chat, with the
// shell's New button among them), then the one tree (SidebarTree.tsx: each
// project with its tickets, rooms and sessions), any enabled feature's
// sidebar sections, the features' quiet foot rows (`sidebarFoot`), and a
// footer for the shell's own rows (the phone sheet's way to Settings).
//
// The tree takes the panel's spare height and scrolls on its own, like a
// `fill` section (weight 3), so the top area and any section headers stay in
// view.
//
// A `fill` section (a long list) shrinks to the panel's spare height and
// scrolls on its own, so every section header stays in view however long it
// grows. Fill sections split that height by their weight (each starts from
// nothing and grows by `flexGrow: weight`), but none past its content
// (`max-h-max`), so one with little to show takes only that and leaves the
// rest to the others. Entries mark the view they open with
// `aria-current="page"` while it is shown (`useShownIn`); one style here
// marks them alike in every section.

import { cn } from "@dev-hub/core/ui";
import type { ReactNode } from "react";
import { useShellUi } from "../features.ts";
import { NewButton } from "./NewButton.tsx";
import { SidebarTree } from "./SidebarTree.tsx";

// The scroll box of the tree and of a fill section. Padded so its rows' focus rings
// aren't clipped; its edges fade while rows sit past them (core's scroll-driven
// `scroll-fade-y`, an alpha mask), so a cut row reads as "scroll for more", not a bug.
// Positioned (T-30): a row's absolutely placed piece (an `sr-only` label) is placed
// against this box and clipped by it; unpositioned, it was placed against the shell's
// scroller around the sidebar and grew it into a second scrollbar.
const scrollBox = "relative -mx-2 -mt-1 min-h-0 scroll-fade-y overflow-y-auto px-2 py-1";

// The current entry's look, the same as a selected session row's.
const current =
  "[&_[aria-current=page]]:bg-sidebar-accent [&_[aria-current=page]]:font-medium [&_[aria-current=page]]:text-sidebar-accent-foreground";

/**
 * The running features' top rows and sections; they change as the user
 * switches features. `onAction` runs when the New menu's entry was chosen
 * (the phone's sheet closes on it).
 */
export function Sidebar({ onAction }: { onAction?: () => void }) {
  const { sidebar: main, sidebarTop, sidebarFoot, commands, tree } = useShellUi();
  const makes = commands.some((c) => c.create);
  const hasTree = tree.sources.length > 0;
  const hasTop = sidebarTop.length > 0 || makes;
  // The shell's New button sits at 0 among the features' rows.
  const above = sidebarTop.filter((row) => (row.order ?? 0) < 0);
  const below = sidebarTop.filter((row) => (row.order ?? 0) >= 0);
  return (
    <nav
      aria-label="Sidebar"
      data-shell-sidebar
      className={cn("flex min-h-0 flex-1 flex-col gap-5 px-2 py-3", current)}
    >
      {main.length === 0 && !hasTop && !hasTree && (
        <p className="px-2 text-sm text-muted-foreground">
          No enabled feature adds to the sidebar.
        </p>
      )}
      {hasTop && (
        // No header: what is reached all day, in a fixed order. Never shrinks; the
        // sections below share what height is left.
        <div data-sidebar-top className="flex shrink-0 flex-col gap-1">
          {above.map(({ id, Row }) => (
            <Row key={id} />
          ))}
          {makes && <NewButton onAction={onAction} />}
          {below.map(({ id, Row }) => (
            <Row key={id} />
          ))}
        </div>
      )}
      {hasTree && (
        <div
          data-sidebar-scroll
          className={cn(scrollBox, "mt-0 max-h-max shrink basis-0")}
          style={{ flexGrow: 3 }}
        >
          <SidebarTree tree={tree} />
        </div>
      )}
      {main.map(({ id, title, fill, Section }) => (
        <section
          key={id}
          aria-labelledby={`sidebar-${id}`}
          data-sidebar-section={id}
          className={cn(
            "flex flex-col gap-1",
            fill ? "min-h-24 max-h-max shrink basis-0" : "shrink-0",
          )}
          style={fill ? { flexGrow: typeof fill === "object" ? fill.weight : 1 } : undefined}
        >
          <h2
            id={`sidebar-${id}`}
            className="shrink-0 px-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"
          >
            {title}
          </h2>
          {fill ? (
            <div data-sidebar-scroll className={scrollBox}>
              <Section />
            </div>
          ) : (
            <Section />
          )}
        </section>
      ))}
      {sidebarFoot.length > 0 && (
        // Pinned under the sections; a row with nothing to say renders nothing.
        <div data-sidebar-foot className="mt-auto flex shrink-0 flex-col gap-1 empty:hidden">
          {sidebarFoot.map(({ id, Row }) => (
            <Row key={id} />
          ))}
        </div>
      )}
    </nav>
  );
}

/** The shell's own rows, pinned under the sections. */
export function SidebarFooter({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 flex-col gap-1 border-t px-2 py-2">{children}</div>;
}
