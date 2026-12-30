// What `pages.guide` tells an agent about writing a page on dev-hub's base
// (docs/specs/pages.md 5). Every class named here is in PAGE_BASE_CSS
// (guide.test.ts).

import { FILE_MAX, HTML_MAX, PAGE_FILES_MAX } from "./contract.ts";

export const GUIDE = `# Writing a dev-hub page

A page is a **body fragment** of HTML. dev-hub shows it in a sandboxed frame with its base
stylesheet, in dev-hub's own colours (light or dark follow the app), so plain HTML already looks
right: write content, not styling.

## What runs and what doesn't
- No scripts: \`<script>\`, \`onclick=\` and \`javascript:\` links never run. No forms.
- Nothing loads from the network: no remote images, fonts, stylesheets or iframes. Images are
  inline \`<svg>\`, \`data:\` URLs, or files stored with the page (below).
- Links open in a new browser tab; \`#id\` links scroll to that element.
- A \`<style>\` of your own is fine; use the variables below rather than fixed colours.
- At most ${HTML_MAX.toLocaleString("en")} characters.

## Video and images stored with the page
For a recording (a Playwright webm of a demo) or a screenshot, store the file with the page:
\`pages.attach { projectId, id, path }\`, where \`path\` is the file's absolute path in the
project's folder (worktrees included) or the temp folder. PNG, JPEG, GIF, WebP, MP4 and WebM,
read from the bytes; at most ${FILE_MAX / 1_000_000} MB a file and ${PAGE_FILES_MAX / 1_000_000} MB for a page's files. The page
keeps its copy when the worktree goes. Then refer to it by name, in a figure that says what it
shows (a video has no captions here):

\`\`\`html
<figure>
  <video controls muted poster="files/demo.png" src="files/demo.webm"></video>
  <figcaption>Checkout with a saved card: the order is placed and the receipt opens.</figcaption>
</figure>
<img src="files/shot.png" alt="The receipt page, showing the order number and total">
\`\`\`

- Images and videos shrink to the pane. Take the poster from the recording itself (same size), or
  give the video \`width\` and \`height\`, so the page doesn't jump when the video loads.
- Alt text says what a screenshot shows; \`alt=""\` for a decorative one.
- Every player gets controls, and the reader can turn the sound on. \`autoplay\` is kept only
  with \`muted\`; leave it out unless the loop is the point. There is no full screen in a page.
- Names keep letters, digits, \`.\`, \`_\` and \`-\` (attach answers with the name it stored);
  the same name replaces the file. A reference to a name the page has no file of shows a warning
  in its place, and pages.create and pages.update answer with \`missing\`.
- \`page.files\` lists the files with \`used\`: one the HTML doesn't use goes at the first save
  24 hours after its attach; \`pages.detach\` removes one now.

## Elements
\`h1\` (the page's own title, once), \`h2\` sections (with a rule under them), \`h3\`, \`h4\` (small caps
label), \`p\`, \`ul\`/\`ol\`, \`table\` (\`th\` header cells; \`td class="num"\` right-aligns numbers),
\`pre\`/\`code\`, \`blockquote\`, \`figure\` + \`figcaption\`, \`details\` + \`summary\` for folding, \`hr\`.

## Classes
- Callouts (a block with a coloured edge): \`note\` (information), \`ok\` (done, agreed), \`warn\`
  (a caution), \`danger\` (a risk, a failure), \`wait\` (needs the person's decision).
- Status label, \`badge\` plus a tone: \`<span class="badge ok">Done</span>\`; tones \`ok\`, \`warn\`, \`danger\`, \`wait\`,
  \`info\`, \`neutral\`. Always a word, never colour alone.
- Layout: \`grid\` (cards side by side, wrapping) holding \`card\`s; \`cols\` (two or three columns
  of text); \`kv\` on a \`dl\` (key–value pairs).
- \`steps\` on an \`ol\`: numbered steps joined by a line (a plan, a flow).
- \`bars\`: a bar chart in CSS. Each row is
  \`<div style="--v: 40%"><span>Label</span><b>40</b></div>\`; add \`ok\`, \`warn\`, \`danger\`, \`wait\`
  or \`neutral\` to a row for its tone.
- Text: \`lead\` (an opening paragraph), \`muted\`, \`small\`, \`mono\`.
- Width: the page fills the pane, as wide as the person made it. For a centred reading column
  (60rem), wrap the page or a part in \`narrow\` (\`<div class="narrow">\`), or set a width of your
  own in a \`<style>\`. Tables are as wide as their content and scroll sideways inside themselves
  when wider than the space they are in; for a full-width table, give it
  \`style="display: table; width: 100%"\`.
- In \`<svg>\`: \`line\` (a border-coloured stroke), \`fill-muted\`, \`tone-ok\`, \`tone-warn\`,
  \`tone-danger\`, \`tone-wait\`, \`tone-info\` (fill and stroke in a status tone). Text in an svg takes
  the page's colour; use \`currentColor\` for strokes. Give an svg a \`viewBox\` so it scales; it grows to at
  most 60rem, or to the \`width\` you give it.

## Variables
\`--background\`, \`--foreground\`, \`--muted\`, \`--muted-foreground\`, \`--border\`, \`--card\`, \`--primary\`,
and per tone \`--status-<tone>\` with \`--status-<tone>-soft\` (success, warning, danger, info, waiting,
neutral). Charts: \`--chart-1\` to \`--chart-5\`; diffs: \`--diff-added\`, \`--diff-removed\` (with
\`-foreground\`); \`--radius\` for corners; \`--font-sans\`, \`--font-mono\` and \`--font-heading\`; \`--font-weight-semibold\` for headings. They follow the person's
appearance (Settings → Appearance), and the page is drawn again when it changes.

## Example
\`\`\`html
<h1>Checkout retry plan</h1>
<p class="lead">How failed charges are retried, and what changes.</p>
<div class="wait"><b>Your call:</b> retry three times, or five?</div>
<h2>Steps</h2>
<ol class="steps"><li><b>Charge fails</b>: the order waits.</li><li><b>Retry</b> after 1h, 6h, 24h.</li></ol>
<h2>Failures by cause</h2>
<div class="bars">
  <div style="--v: 70%" class="danger"><span>Card declined</span><b>70</b></div>
  <div style="--v: 20%"><span>Timeout</span><b>20</b></div>
</div>
<table><tr><th>Part</th><th>State</th></tr>
  <tr><td>Retry job</td><td><span class="badge ok">Built</span></td></tr></table>
\`\`\`

Keep one page per subject and change it as the work goes on (pages.update with \`edits\` for small
changes); the person sees each save at once.
A long page is read in parts by its \`h2\` sections: give each a short \`id\` so its anchor stays
the same when its heading changes.
`;
