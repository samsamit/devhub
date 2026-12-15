import * as React from "react";
import {
  createCssVariablesTheme,
  createHighlighterCore,
  type GrammarState,
  type HighlighterCore,
  type ThemeRegistration,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

// Add the languages you need. Each one loads the first time it is used.
const languages = {
  bash: () => import("shiki/langs/shellscript.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
};

const aliases: Record<string, keyof typeof languages> = {
  js: "javascript",
  md: "markdown",
  py: "python",
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  ts: "typescript",
  yml: "yaml",
  zsh: "bash",
};

/**
 * Code colours come from the appearance's `--code-*` tokens (core/ui/theme.css,
 * docs/specs/appearance.md 2): shiki's css-variables theme, its
 * `--code-token-<name>` names shortened to `--code-<name>`. ANSI output keeps
 * GitHub's light and dark themes: its 16 terminal colours are no tokens.
 */
const CODE_THEME = "dev-hub-code";
function codeTheme(): ThemeRegistration {
  const theme = createCssVariablesTheme({ name: CODE_THEME, variablePrefix: "--code-" });
  return JSON.parse(JSON.stringify(theme).replaceAll("var(--code-token-", "var(--code-"));
}

let highlighter: Promise<HighlighterCore> | undefined;

function getHighlighter() {
  highlighter ??= createHighlighterCore({
    themes: [
      codeTheme(),
      import("shiki/themes/github-light.mjs"),
      import("shiki/themes/github-dark.mjs"),
    ],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });

  return highlighter;
}

function getLanguage(language: string) {
  const name = language.toLowerCase();

  if (name === "ansi") {
    return name;
  }

  if (name in languages) {
    return name as keyof typeof languages;
  }

  return aliases[name] ?? null;
}

// Loads a language and returns a highlighter for it, or null for a language
// that is not listed.
export async function loadHighlighter(language: string) {
  const lang = getLanguage(language);

  if (!lang) {
    return null;
  }

  const shiki = await getHighlighter();

  if (lang !== "ansi" && !shiki.getLoadedLanguages().includes(lang)) {
    await shiki.loadLanguage(languages[lang]);
  }

  return {
    // Returns one React node per line, and the grammar state after the last
    // line. Pass that state back to continue where the code left off.
    highlight(code: string, state?: GrammarState) {
      const ansi = lang === "ansi";
      const tokenize = (text: string) =>
        shiki.codeToTokens(
          text,
          ansi
            ? {
                lang,
                themes: { light: "github-light", dark: "github-dark" },
                defaultColor: false,
                grammarState: state,
              }
            : { lang, theme: CODE_THEME, grammarState: state },
        ).tokens;

      // ANSI has no grammar state, so each line is tokenized on its own and
      // gets the same colors whether it arrives in one piece or streams.
      const tokens = ansi ? code.split("\n").flatMap((line) => tokenize(line)) : tokenize(code);

      return {
        lines: tokens.map((line) =>
          line.map((token, index) =>
            ansi ? (
              <span
                key={index}
                style={token.htmlStyle as React.CSSProperties}
                className="text-(--shiki-light) dark:text-(--shiki-dark)"
              >
                {token.content}
              </span>
            ) : (
              <span key={index} style={{ color: token.color ?? "var(--code-foreground)" }}>
                {token.content}
              </span>
            ),
          ),
        ),
        state: shiki.getLastGrammarState(tokens),
      };
    },
  };
}

/** A piece of a line and its colour (a `var(--code-*)`; none: the code's text colour). */
export type Token = { content: string; color?: string };

/** Lines longer than this aren't tokenized (minified code): they come back as one token. */
const MAX_LINE = 2000;

/**
 * Loads a language and returns a tokenizer for it, or null for a language that is not
 * listed (and for terminal output, which has no grammar). It gives plain tokens, for a
 * view that draws them itself (core's PatchView); `state` continues where code left off.
 */
export async function loadTokenizer(language: string) {
  const lang = getLanguage(language);
  if (!lang || lang === "ansi") return null;
  const shiki = await getHighlighter();
  if (!shiki.getLoadedLanguages().includes(lang)) await shiki.loadLanguage(languages[lang]);
  return {
    tokenize(code: string, state?: GrammarState) {
      const tokens = shiki.codeToTokens(code, {
        lang,
        theme: CODE_THEME,
        grammarState: state,
        tokenizeMaxLineLength: MAX_LINE,
      }).tokens;
      return {
        lines: tokens.map((line) =>
          line.map((t): Token =>
            t.color ? { content: t.content, color: t.color } : { content: t.content },
          ),
        ),
        state: shiki.getLastGrammarState(tokens),
      };
    },
  };
}

const EXTENSIONS: Record<string, string> = {
  cjs: "javascript",
  cts: "typescript",
  htm: "html",
  jsonc: "json",
  json5: "json",
  mdx: "markdown",
  mjs: "javascript",
  mts: "typescript",
  rs: "rust",
};

/** The language a file's path names by its extension, or null (shown as plain text). */
export function languageOf(path: string): string | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
  if (!ext) return null;
  const lang = getLanguage(EXTENSIONS[ext] ?? ext);
  return lang === "ansi" ? null : lang;
}

// Returns one React node per line, or null for a language that is not listed.
export async function highlightCode(code: string, language: string) {
  const highlighter = await loadHighlighter(language);

  return highlighter ? highlighter.highlight(code).lines : null;
}
