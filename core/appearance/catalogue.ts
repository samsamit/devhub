// The appearance's token catalogue (docs/specs/appearance.md 2, ADR 0010):
// every token a person or agent may set, with its kind, group and level, and
// the Neutral values, which are core/ui/theme.css's (a test keeps the two
// equal). Pure data: the server, the browser and the tests share it.

export const COLOUR_GROUPS = [
  "accent",
  "surfaces",
  "quiet",
  "lines",
  "danger",
  "sidebar",
  "status",
  "charts",
  "diff",
  "code",
  "selection",
  "scrollbar",
  "shadow",
] as const;
export type ColourGroup = (typeof COLOUR_GROUPS)[number];

/** Basic tokens show first in Settings; advanced ones sit in "All tokens". */
export type Level = "basic" | "advanced";

export const GROUP_LABELS: Record<ColourGroup, string> = {
  accent: "Accent",
  surfaces: "Surfaces",
  quiet: "Quiet",
  lines: "Lines",
  danger: "Danger",
  sidebar: "Sidebar",
  status: "Status",
  charts: "Charts",
  diff: "Diff",
  code: "Code syntax",
  selection: "Selection",
  scrollbar: "Scrollbar",
  shadow: "Shadow",
};

type Row = readonly [
  name: string,
  group: ColourGroup,
  level: Level,
  light: string | null,
  dark: string | null,
  options?: { seed?: true; label?: string },
];

const TONES = ["success", "warning", "danger", "info", "waiting", "neutral"] as const;
const TONE_VALUES: Record<(typeof TONES)[number], [string, string, string, string]> = {
  // text light, soft light, text dark, soft dark
  success: [
    "oklch(0.5 0.13 150)",
    "oklch(0.96 0.03 150)",
    "oklch(0.78 0.14 150)",
    "oklch(0.28 0.05 150)",
  ],
  warning: [
    "oklch(0.52 0.12 70)",
    "oklch(0.96 0.04 85)",
    "oklch(0.82 0.13 80)",
    "oklch(0.29 0.05 80)",
  ],
  danger: [
    "oklch(0.52 0.19 27)",
    "oklch(0.96 0.03 27)",
    "oklch(0.75 0.15 25)",
    "oklch(0.28 0.06 25)",
  ],
  info: [
    "oklch(0.5 0.14 250)",
    "oklch(0.96 0.03 250)",
    "oklch(0.77 0.12 250)",
    "oklch(0.28 0.05 250)",
  ],
  waiting: [
    "oklch(0.5 0.16 300)",
    "oklch(0.96 0.03 300)",
    "oklch(0.78 0.12 300)",
    "oklch(0.28 0.05 300)",
  ],
  neutral: ["oklch(0.5 0 0)", "oklch(0.96 0 0)", "oklch(0.75 0 0)", "oklch(0.28 0 0)"],
};

const ROWS: readonly Row[] = [
  [
    "primary",
    "accent",
    "basic",
    "oklch(0.205 0 0)",
    "oklch(0.922 0 0)",
    { seed: true, label: "Accent" },
  ],
  ["primary-foreground", "accent", "advanced", "oklch(0.985 0 0)", "oklch(0.205 0 0)"],
  ["ring", "accent", "advanced", "oklch(0.708 0 0)", "oklch(0.556 0 0)", { label: "Focus ring" }],

  ["background", "surfaces", "basic", "oklch(1 0 0)", "oklch(0.145 0 0)", { seed: true }],
  [
    "foreground",
    "surfaces",
    "basic",
    "oklch(0.145 0 0)",
    "oklch(0.985 0 0)",
    { seed: true, label: "Text" },
  ],
  ["card", "surfaces", "advanced", "oklch(1 0 0)", "oklch(0.205 0 0)"],
  ["card-foreground", "surfaces", "advanced", "oklch(0.145 0 0)", "oklch(0.985 0 0)"],
  ["popover", "surfaces", "advanced", "oklch(1 0 0)", "oklch(0.205 0 0)"],
  ["popover-foreground", "surfaces", "advanced", "oklch(0.145 0 0)", "oklch(0.985 0 0)"],

  ["secondary", "quiet", "advanced", "oklch(0.97 0 0)", "oklch(0.269 0 0)"],
  ["secondary-foreground", "quiet", "advanced", "oklch(0.205 0 0)", "oklch(0.985 0 0)"],
  ["muted", "quiet", "advanced", "oklch(0.97 0 0)", "oklch(0.269 0 0)"],
  [
    "muted-foreground",
    "quiet",
    "advanced",
    "oklch(0.556 0 0)",
    "oklch(0.708 0 0)",
    { label: "Muted text" },
  ],
  ["accent", "quiet", "advanced", "oklch(0.97 0 0)", "oklch(0.269 0 0)", { label: "Hover fill" }],
  ["accent-foreground", "quiet", "advanced", "oklch(0.205 0 0)", "oklch(0.985 0 0)"],

  ["border", "lines", "advanced", "oklch(0.922 0 0)", "oklch(1 0 0 / 10%)"],
  ["input", "lines", "advanced", "oklch(0.922 0 0)", "oklch(1 0 0 / 15%)"],

  [
    "destructive",
    "danger",
    "advanced",
    "oklch(0.577 0.245 27.325)",
    "oklch(0.704 0.191 22.216)",
    { seed: true },
  ],

  ["sidebar", "sidebar", "basic", "oklch(0.985 0 0)", "oklch(0.205 0 0)", { seed: true }],
  ["sidebar-foreground", "sidebar", "advanced", "oklch(0.145 0 0)", "oklch(0.985 0 0)"],
  ["sidebar-primary", "sidebar", "advanced", "oklch(0.205 0 0)", "oklch(0.488 0.243 264.376)"],
  ["sidebar-primary-foreground", "sidebar", "advanced", "oklch(0.985 0 0)", "oklch(0.985 0 0)"],
  ["sidebar-accent", "sidebar", "advanced", "oklch(0.97 0 0)", "oklch(0.269 0 0)"],
  ["sidebar-accent-foreground", "sidebar", "advanced", "oklch(0.205 0 0)", "oklch(0.985 0 0)"],
  ["sidebar-border", "sidebar", "advanced", "oklch(0.922 0 0)", "oklch(1 0 0 / 10%)"],
  ["sidebar-ring", "sidebar", "advanced", "oklch(0.708 0 0)", "oklch(0.556 0 0)"],

  ...TONES.flatMap((tone): Row[] => {
    const [text, soft, textDark, softDark] = TONE_VALUES[tone];
    return [
      [`status-${tone}`, "status", "advanced", text, textDark, { seed: true }],
      [`status-${tone}-soft`, "status", "advanced", soft, softDark],
    ];
  }),

  // shadcn's neutral chart colours.
  ["chart-1", "charts", "advanced", "oklch(0.646 0.222 41.116)", "oklch(0.488 0.243 264.376)"],
  ["chart-2", "charts", "advanced", "oklch(0.6 0.118 184.704)", "oklch(0.696 0.17 162.48)"],
  ["chart-3", "charts", "advanced", "oklch(0.398 0.07 227.392)", "oklch(0.769 0.188 70.08)"],
  ["chart-4", "charts", "advanced", "oklch(0.828 0.189 84.429)", "oklch(0.627 0.265 303.9)"],
  ["chart-5", "charts", "advanced", "oklch(0.769 0.188 70.08)", "oklch(0.645 0.246 16.439)"],

  // Diffs used the success and danger tones; these start equal to them.
  ["diff-added", "diff", "advanced", TONE_VALUES.success[1], TONE_VALUES.success[3]],
  ["diff-added-foreground", "diff", "advanced", TONE_VALUES.success[0], TONE_VALUES.success[2]],
  ["diff-removed", "diff", "advanced", TONE_VALUES.danger[1], TONE_VALUES.danger[3]],
  ["diff-removed-foreground", "diff", "advanced", TONE_VALUES.danger[0], TONE_VALUES.danger[2]],

  // shiki's css-variables theme, filled with GitHub light and dark.
  [
    "code-foreground",
    "code",
    "advanced",
    "oklch(0.2781 0.0117 248.247)",
    "oklch(0.9177 0.0063 255.477)",
  ],
  [
    "code-keyword",
    "code",
    "advanced",
    "oklch(0.5879 0.1927 20.469)",
    "oklch(0.7214 0.1616 15.494)",
  ],
  [
    "code-string",
    "code",
    "advanced",
    "oklch(0.3108 0.1012 255.87)",
    "oklch(0.8289 0.0877 252.458)",
    { label: "Other strings" },
  ],
  [
    "code-string-expression",
    "code",
    "advanced",
    "oklch(0.3108 0.1012 255.87)",
    "oklch(0.8289 0.0877 252.458)",
    { label: "Quoted strings and tags" },
  ],
  [
    "code-comment",
    "code",
    "advanced",
    "oklch(0.5514 0.019 250.976)",
    "oklch(0.5514 0.019 250.976)",
  ],
  [
    "code-function",
    "code",
    "advanced",
    "oklch(0.5015 0.1883 294.988)",
    "oklch(0.7267 0.1367 299.149)",
  ],
  [
    "code-constant",
    "code",
    "advanced",
    "oklch(0.4949 0.1801 257.601)",
    "oklch(0.7685 0.1214 252.339)",
  ],
  [
    "code-parameter",
    "code",
    "advanced",
    "oklch(0.6482 0.18 45.869)",
    "oklch(0.8111 0.1242 55.085)",
  ],
  [
    "code-punctuation",
    "code",
    "advanced",
    "oklch(0.2781 0.0117 248.247)",
    "oklch(0.9177 0.0063 255.477)",
  ],
  ["code-link", "code", "advanced", "oklch(0.3108 0.1012 255.87)", "oklch(0.9382 0.0311 248.159)"],
  [
    "code-inserted",
    "code",
    "advanced",
    "oklch(0.5464 0.1442 147.32)",
    "oklch(0.8512 0.1406 150.336)",
  ],
  [
    "code-deleted",
    "code",
    "advanced",
    "oklch(0.4959 0.1832 24.187)",
    "oklch(0.8287 0.0932 11.792)",
  ],
  ["code-changed", "code", "advanced", "oklch(0.6482 0.18 45.869)", "oklch(0.8111 0.1242 55.085)"],

  // The browser's own until set (null): theme.css doesn't declare them.
  ["selection", "selection", "advanced", null, null],
  ["selection-foreground", "selection", "advanced", null, null],
  ["scrollbar-thumb", "scrollbar", "advanced", null, null],
  ["scrollbar-track", "scrollbar", "advanced", null, null],

  // Tailwind's shadows, black at 25% scaled per size (theme.css @theme).
  ["shadow-color", "shadow", "advanced", "oklch(0 0 0 / 25%)", "oklch(0 0 0 / 25%)"],
];

export type ColourTokenInfo = {
  name: string;
  group: ColourGroup;
  level: Level;
  /** Drives derived tokens (spec section 3). */
  seed: boolean;
  /** How Settings names it. */
  label: string;
};

const labelOf = (name: string) =>
  name
    .split("-")
    .map((w, i) => (i === 0 ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ");

export const COLOUR_TOKENS: readonly ColourTokenInfo[] = ROWS.map(
  ([name, group, level, , , options]) => ({
    name,
    group,
    level,
    seed: options?.seed === true,
    label: options?.label ?? labelOf(name),
  }),
);

export const COLOUR_TOKEN_NAMES: readonly string[] = COLOUR_TOKENS.map((t) => t.name);

/** Per mode, a token's Neutral value, or null where the browser's own applies. */
export type ModeValues = Readonly<Record<string, string | null>>;

/** The Neutral theme: core/ui/theme.css's values, per mode. */
export const NEUTRAL: { light: ModeValues; dark: ModeValues } = {
  light: Object.fromEntries(ROWS.map(([name, , , light]) => [name, light])),
  dark: Object.fromEntries(ROWS.map(([name, , , , dark]) => [name, dark])),
};

export const MODES = ["light", "dark"] as const;
export type Mode = (typeof MODES)[number];
