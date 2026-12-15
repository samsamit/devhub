// Markdown, rendered safely, and the one viewer for Markdown files.
//
// `Markdown` renders text: react-markdown builds React elements (no
// innerHTML), raw HTML in the text is dropped (`skipHtml`) and link URLs go
// through its default transform, which removes javascript: and the like.
// Images never load by themselves (a URL could carry data out): an image
// shows as its alt text and a link to its URL. Claude's chat messages use it.
// One exception, for text from outside dev-hub: the caller's `media` slot may
// draw an https image itself (pulls shows a PR's GitHub media, read through a
// verb: docs/specs/pr-media.md); where it gives null, the link stays.
// Live mentions (docs/specs/mentions.md): a `devhub:<kind>/` link, and what
// the running features' kinds recognise in plain text, render as those kinds'
// chips; `devhub:` is the one extra scheme, and it never becomes an href.
//
// `MarkdownViewer` shows a Markdown file (SKILL.md, an agent, CLAUDE.md…)
// with a Preview / Code toggle: Preview renders the body under a tidy header
// of its frontmatter fields, Code shows the source, wrapped, or a text box
// when the caller edits it. The caller splits the frontmatter, as the rules
// for it (Claude Code's) belong to the feature that reads the file.

import {
  createContext,
  memo,
  useContext,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "../components/code-block.tsx";
import { Textarea } from "../components/textarea.tsx";
import { ToggleGroup, ToggleGroupItem } from "../components/toggle-group.tsx";
import { useHighlightedCode } from "../hooks/use-highlighted-code.ts";
import { cn } from "../lib/utils.ts";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Mention, useMentionKinds, useMentionScope } from "../../client/mentions.ts";
import { parseMention } from "../../mentions.ts";
import { RECOGNISED, remarkMentions } from "./mention-remark.ts";

/** Draws an https image of external text itself, or gives null to keep the link (`Markdown`'s `media`). */
export type MarkdownMedia = (src: string, alt: string, title?: string) => ReactNode | null;

/** How a Markdown block is laid out and whose text it is (`Markdown`'s `page`, `external`, `media`). */
const Options = createContext<{ page: boolean; external: boolean; media?: MarkdownMedia }>({
  page: false,
  external: false,
});

function FencedCode({ code, language }: { code: string; language: string }) {
  const lines = useHighlightedCode(code, language);
  // In a page a block grows with its code and scrolls only sideways (one scroll per page).
  const { page } = useContext(Options);
  return (
    <CodeBlock className="my-1">
      <CodeBlockHeader>
        <CodeBlockTitle>{language || "text"}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={code} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent className={page ? "overflow-y-hidden" : "max-h-96"}>
        {lines.map((line, i) => (
          <CodeBlockLine key={i}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}

function Code({ className, children, ...props }: ComponentProps<"code">) {
  const language = /language-([\w+-]+)/.exec(className ?? "")?.[1];
  const text = typeof children === "string" ? children : "";
  // react-markdown gives block code a language class or a trailing newline.
  if (language !== undefined || text.includes("\n")) {
    return <FencedCode code={text.replace(/\n$/, "")} language={language ?? ""} />;
  }
  return (
    <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs" {...props}>
      {children}
    </code>
  );
}

const linkClass = "text-foreground underline underline-offset-3 hover:text-muted-foreground";

function Link({ href, ...props }: ComponentProps<"a">) {
  const { external } = useContext(Options);
  // Text from outside dev-hub (GitHub's) makes no live mentions: a devhub: link stays text.
  const mention = href && !external ? parseMention(href) : null;
  if (mention) {
    const exact = (props as Record<string, unknown>)[RECOGNISED] !== "text";
    return <Mention {...mention} label={props.children} exact={exact} />;
  }
  // Text from outside dev-hub opens https only; dev-hub's own may link http and mail too.
  const opens = external ? /^https:\/\//i : /^(?:https?:|mailto:)/i;
  return href && opens.test(href) ? (
    <a {...props} href={href} target="_blank" rel="noreferrer noopener" className={linkClass} />
  ) : (
    <span className="underline decoration-dotted underline-offset-3" title={href}>
      {props.children}
    </span>
  );
}

function Image({ src, alt, title }: { src?: unknown; alt?: string; title?: string }) {
  const { external, media } = useContext(Options);
  // `urlTransform` lets `devhub:` through for links; an image's never becomes an href. Text
  // from outside dev-hub links an image only by an https address (never one of dev-hub's own).
  const safe = typeof src === "string" ? defaultUrlTransform(src) : "";
  const url = external && !/^https:\/\//i.test(safe) ? "" : safe;
  const drawn = external && url && media ? media(url, alt ?? "", title) : null;
  if (drawn !== null && drawn !== undefined) return <>{drawn}</>;
  return (
    <span className="text-muted-foreground">
      Image{alt ? `: ${alt}` : ""}
      {url ? (
        <>
          {" "}
          (
          <a href={url} target="_blank" rel="noreferrer noopener" className={linkClass}>
            {url}
          </a>
          )
        </>
      ) : null}
    </span>
  );
}

const components: Components = {
  // The fenced block renders its own container; drop the outer <pre>.
  pre: ({ children }) => <>{children}</>,
  code: ({ node: _node, ...props }) => <Code {...props} />,
  // A relative link (a skill's `reference.md`) has nowhere to go in dev-hub: shown as text.
  a: ({ node: _node, href, ...props }) => <Link href={href} {...props} />,
  img: ({ src, alt, title }) => <Image src={src} alt={alt} title={title} />,
};

// `devhub:` links pass as written (they never become an href); every other URL goes through the default.
const urlTransform = (url: string) =>
  url.toLowerCase().startsWith("devhub:") ? url : defaultUrlTransform(url);

/**
 * `reading`'s type: 16px on 28px lines, headings a step apart and nearer their own text. It
 * fills its column, as code and tables do (T-88).
 */
const READING =
  "text-base leading-7 [&_:not(pre)>code]:text-sm [&_h1]:text-xl [&_h2]:text-lg [&_h4]:text-base [&_h4]:font-medium [&_table]:text-sm [&>:is(h1,h2,h3,h4):not(:first-child)]:mt-4";

type Finders = Parameters<typeof remarkMentions>[0];

/**
 * Splits Markdown at blank lines outside code fences, so a streaming message
 * re-parses only its last block; the finished blocks keep their memo.
 */
export function splitBlocks(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker;
      else if (marker.startsWith(fence)) fence = null;
    }
    if (fence === null && line.trim() === "" && current.length > 0) {
      blocks.push(current.join("\n"));
      current = [];
    } else if (fence !== null || line.trim() !== "") {
      current.push(line);
    }
  }
  if (current.length > 0) blocks.push(current.join("\n"));
  return blocks;
}

const Block = memo(function Block({
  text,
  finders,
  project,
  external,
}: {
  text: string;
  finders: Finders;
  project: string | undefined;
  external: boolean;
}) {
  const plugins = useMemo(
    () =>
      external ? [remarkGfm] : [remarkGfm, remarkMentions(finders, project ? { project } : {})],
    [finders, project, external],
  );
  return (
    <ReactMarkdown
      remarkPlugins={plugins}
      components={components}
      urlTransform={urlTransform}
      skipHtml
    >
      {text}
    </ReactMarkdown>
  );
});

/** The running kinds that recognise plain text; the same array while the kinds are unchanged. */
function useFinders(): Finders {
  const kinds = useMentionKinds();
  return useMemo(() => kinds.flatMap(({ kind, find }) => (find ? [{ kind, find }] : [])), [kinds]);
}

/**
 * Markdown text as chat content: headings, lists, tables, code blocks, links,
 * and live mentions (in the project a `MentionScopeProvider` around it names).
 * `reading`: text people read at length (a ticket's description and comments):
 * larger type, stepped headings with room above them.
 * `page`: in a page that scrolls as one (the ticket page), code blocks grow
 * with their code and scroll only sideways. `external`: text written outside
 * dev-hub (a GitHub comment) makes no live mentions. `media` (external text
 * only; pass a stable function): draws an https image itself (given its alt
 * text and Markdown title), or null keeps
 * the alt text and link. What it draws sits in a paragraph: phrasing content.
 */
export const Markdown = memo(function Markdown({
  text,
  page = false,
  reading = false,
  external = false,
  media,
}: {
  text: string;
  page?: boolean;
  reading?: boolean;
  external?: boolean;
  media?: MarkdownMedia;
}) {
  const finders = useFinders();
  const { project } = useMentionScope();
  const options = useMemo(() => ({ page, external, media }), [page, external, media]);
  return (
    <Options.Provider value={options}>
      <div
        className={cn(
          "flex min-w-0 flex-col gap-3 text-sm leading-relaxed wrap-break-word *:my-0 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold [&_h4]:font-semibold [&_li]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:text-xs [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_ul]:list-disc [&_ul]:pl-5",
          reading && READING,
        )}
      >
        {/* Text from elsewhere is whole, and reads as it does there only when parsed whole: a
            footnote or a fence may span the blank lines a streaming message is split at. */}
        {(external ? [text] : splitBlocks(text)).map((block, i) => (
          <Block key={i} text={block} finders={finders} project={project} external={external} />
        ))}
      </div>
    </Options.Provider>
  );
});

export type MarkdownMode = "preview" | "code";

/** One frontmatter value for people: lists as lists, booleans as On or Off, objects as fields. */
function FieldValue({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === "") {
    return <span className="text-muted-foreground italic">Empty</span>;
  }
  if (typeof value === "boolean") return <>{value ? "On" : "Off"}</>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-muted-foreground italic">None</span>;
    return (
      <ul className="flex flex-wrap gap-1">
        {value.map((item, i) => (
          <li key={i} className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs break-all">
            {typeof item === "object" && item !== null ? <Fields fields={item} /> : String(item)}
          </li>
        ))}
      </ul>
    );
  }
  if (typeof value === "object") return <Fields fields={value} nested />;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return <span className="whitespace-pre-wrap">{text}</span>;
}

function Fields({ fields, nested = false }: { fields: object; nested?: boolean }) {
  return (
    <dl
      className={cn(
        // Stacked (narrow), each key sits closer to its own value than to the one above.
        "grid min-w-0 grid-cols-1 gap-x-4 gap-y-1 @md:grid-cols-[minmax(5rem,max-content)_minmax(0,1fr)] @md:gap-y-1.5 [&>div:not(:first-child)>dt]:mt-2 @md:[&>div:not(:first-child)>dt]:mt-0",
        nested && "rounded-md border px-2 py-1.5 text-xs",
      )}
    >
      {Object.entries(fields).map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="font-mono text-xs leading-5 text-muted-foreground">{key}</dt>
          <dd className="min-w-0 wrap-break-word">
            <FieldValue value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function SourceCode({ source }: { source: string }) {
  const lines = useHighlightedCode(source.replace(/\n$/, ""), "markdown");
  return (
    <CodeBlock size="sm">
      <CodeBlockContent wrap>
        {lines.map((line, i) => (
          <CodeBlockLine key={i}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}

/**
 * A Markdown file with a Preview / Code toggle. `source` is the whole file;
 * `frontmatter` and `body` are its parts, split by the caller (no frontmatter:
 * null and the source). With `onSourceChange`, Code is a text box and the
 * viewer opens on it.
 */
export function MarkdownViewer({
  source,
  frontmatter = null,
  body = source,
  label = "File",
  defaultMode,
  onSourceChange,
  actions,
  className,
}: {
  source: string;
  frontmatter?: Record<string, unknown> | null;
  body?: string;
  /** Names the file for screen readers: the text box, the toggle and Copy. */
  label?: string;
  /** The side it opens on: Preview, or Code when editing. */
  defaultMode?: MarkdownMode;
  onSourceChange?: (source: string) => void;
  /** Shown at the end of the toolbar, beside the copy button. */
  actions?: ReactNode;
  className?: string;
}) {
  const [mode, setMode] = useState<MarkdownMode>(
    defaultMode ?? (onSourceChange ? "code" : "preview"),
  );
  const fields = frontmatter && Object.keys(frontmatter).length > 0 ? frontmatter : null;
  return (
    <div className={cn("@container flex min-w-0 flex-col gap-2", className)}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          aria-label={`Show ${label} as`}
          value={mode}
          onValueChange={(next) => next && setMode(next as MarkdownMode)}
        >
          <ToggleGroupItem value="preview">Preview</ToggleGroupItem>
          <ToggleGroupItem value="code">Code</ToggleGroupItem>
        </ToggleGroup>
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {!onSourceChange && (
            <CodeBlockCopyButton
              value={source}
              variant="ghost"
              size="icon-sm"
              aria-label={`Copy ${label}`}
            />
          )}
          {actions}
        </div>
      </div>
      {mode === "preview" ? (
        <article
          aria-label={`${label}, preview`}
          className="flex min-w-0 flex-col gap-4 rounded-lg border p-4 @lg:p-5"
        >
          {fields && (
            <header className="border-b pb-4 text-sm">
              <Fields fields={fields} />
            </header>
          )}
          {body.trim() ? (
            <Markdown text={body} />
          ) : (
            <p className="text-sm text-muted-foreground italic">No text.</p>
          )}
        </article>
      ) : onSourceChange ? (
        <Textarea
          aria-label={`Text of ${label}`}
          value={source}
          onChange={(e) => onSourceChange(e.target.value)}
          spellCheck={false}
          autoFocus
          rows={24}
          className="font-mono text-xs leading-relaxed md:text-xs"
        />
      ) : (
        <SourceCode source={source} />
      )}
    </div>
  );
}
