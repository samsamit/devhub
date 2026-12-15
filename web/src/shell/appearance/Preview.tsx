// The draft drawn in real kit pieces, light and dark (docs/specs/appearance.md
// 8.6). Each copy carries the draft's resolved tokens as CSS variables on its
// own box, so only the preview changes until Save; the dark copy also takes
// the `dark` class, so components' `dark:` variants apply inside it. The text
// size is the one thing it can't show: rem follows the page's root.

import {
  COLOUR_TOKENS,
  fontStack,
  type AppearanceMode,
  type ResolvedAppearance,
} from "@dev-hub/core/client";
import {
  Badge,
  Bubble,
  BubbleContent,
  Button,
  cn,
  DiffView,
  Input,
  SidebarButton,
} from "@dev-hub/core/ui";
import { FileTextIcon, HandIcon, SparklesIcon } from "lucide-react";
import type { CSSProperties } from "react";

const SPACING = { compact: "0.225rem", default: "0.25rem", comfortable: "0.275rem" } as const;
const SHADOW = { none: "0", subtle: "0.5", default: "1", strong: "1.6" } as const;

/** One mode's tokens as inline CSS variables, for a box that shows the draft. */
export function scopedStyle(resolved: ResolvedAppearance, mode: AppearanceMode): CSSProperties {
  const style: Record<string, string> = {};
  for (const { name } of COLOUR_TOKENS) {
    const value = resolved[mode].values[name];
    if (value) style[`--${name}`] = value;
  }
  const s = resolved.scalars;
  style["--radius"] = `${s.radius}rem`;
  style["--spacing"] = SPACING[s.density];
  style["--shadow-strength"] = SHADOW[s.shadow];
  style["--font-weight-semibold"] = String(s.headingWeight);
  style["--font-sans"] = fontStack(s.fontSans, "sans");
  style["--font-mono"] = fontStack(s.fontMono, "mono");
  style["--font-heading"] = s.fontHeading ? fontStack(s.fontHeading, "sans") : "var(--font-sans)";
  style.colorScheme = mode;
  return style as CSSProperties;
}

/** Written out whole, so Tailwind finds the classes. */
const TONES = [
  ["Done", "bg-status-success-soft text-status-success"],
  ["Waiting", "bg-status-warning-soft text-status-warning"],
  ["Failed", "bg-status-danger-soft text-status-danger"],
  ["Running", "bg-status-info-soft text-status-info"],
  ["Needs you", "bg-status-waiting-soft text-status-waiting"],
  ["Idle", "bg-status-neutral-soft text-status-neutral"],
] as const;

function Copy({ resolved, mode }: { resolved: ResolvedAppearance; mode: AppearanceMode }) {
  return (
    <div
      data-appearance-preview={mode}
      className={cn(
        "flex min-w-0 overflow-hidden rounded-xl border border-border bg-background font-sans text-foreground shadow-sm",
        mode === "dark" && "dark",
      )}
      style={scopedStyle(resolved, mode)}
    >
      <div className="flex w-28 shrink-0 flex-col gap-0.5 border-e border-sidebar-border bg-sidebar p-1.5 text-sidebar-foreground">
        <SidebarButton icon={<HandIcon />} trailing={<Badge variant="secondary">3</Badge>}>
          Needs you
        </SidebarButton>
        <SidebarButton icon={<SparklesIcon />} className="bg-sidebar-accent">
          Lead
        </SidebarButton>
        <SidebarButton icon={<FileTextIcon />}>A page</SidebarButton>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2 p-2.5">
        <h4 className="text-sm font-semibold">Idempotent invoices</h4>
        <Bubble align="end">
          <BubbleContent>Key it on a header?</BubbleContent>
        </Bubble>
        <p className="text-xs text-muted-foreground">Muted text on the background.</p>
        <div className="flex flex-wrap gap-1">
          {TONES.map(([label, tone]) => (
            <span key={label} className={cn("rounded-md px-1.5 text-xs", tone)}>
              {label}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs">Primary</Button>
          <Button size="xs" variant="outline">
            Outline
          </Button>
          <Button size="xs" variant="secondary">
            Secondary
          </Button>
          <Button size="xs" variant="destructive">
            Destructive
          </Button>
        </div>
        <Input aria-label={`Sample field, ${mode}`} placeholder="A field" className="h-7" />
        <div className="rounded-lg border border-border bg-card p-2 text-card-foreground shadow-md">
          <p className="text-xs font-medium">A card</p>
          <p className="text-xs text-muted-foreground">With a shadow and a border.</p>
        </div>
        <DiffView
          title="invoices.ts"
          oldText={"const invoice = insert(body);"}
          newText={"const key = header();\nconst invoice = insert({ ...body, key });"}
        />
      </div>
    </div>
  );
}

/** The draft, light above dark. */
export function Preview({ resolved }: { resolved: ResolvedAppearance }) {
  return (
    // An illustration: nothing in it takes focus or clicks.
    <div className="flex flex-col gap-3" inert>
      <Copy resolved={resolved} mode="light" />
      <Copy resolved={resolved} mode="dark" />
      {resolved.scalarsSet.includes("textSize") ? (
        <p className="text-xs text-muted-foreground">
          Text size shows once you save: it scales the whole window.
        </p>
      ) : null}
    </div>
  );
}
