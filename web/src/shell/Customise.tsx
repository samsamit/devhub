// The one generic customisation form (P8): a running feature's registered
// customisation, edited for one project. It knows only the schema kinds:
// boolean, enum and text (a control each), a list of flat records (a grid),
// condition lists, which it lays out together as one board
// (docs/specs/settings-projects.md, section 3): a box per field, its entries
// as rows dragged to reorder or to another box, Not shown for the parts no
// box names, and each row's rule ("Only when …") and tone edited under it;
// layouts (ADR 0005), each in the layout editor (`LayoutEditor.tsx`); and
// trees (ADR 0017), each in the tree editor (`TreeEditor.tsx`).
// A feature may draw a live preview of the draft beside the board
// (`customisationPreviews`). A registration with a `try` verb gets that
// verb's answer for the draft (docs/specs/ticket-integrations.md 4): what was
// read, a suggestion, hints beside each pick, suggestions for text, problems,
// a preview of plain rows, and a warning on Save. It saves the whole document
// through `hub.customise`; the store keeps it live (D13).

import { LayoutBoard } from "./ConditionsBoard.tsx";
import {
  callVerb,
  checkDocument,
  documentBytes,
  MAX_DOCUMENT_BYTES,
  useCustomisation,
  useUnsavedSettings,
  type CustomisationItem,
  type CustomisationPreviewProps,
  type FlatKind,
  type Kind,
  treeFields,
  type Subject,
  type Tone,
  type TryResult,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  AlertTitle,
  Badge,
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Skeleton,
  Spinner,
  Gone,
  ConditionIconButton as Tiny,
  type ConditionNames as Names,
} from "@dev-hub/core/ui";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  InfoIcon,
  PlusIcon,
  RefreshCwIcon,
  SparklesIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import {
  Component,
  Fragment,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { useShellUi } from "../features.ts";
import {
  asList,
  blank,
  FlatInput,
  OffersContext,
  RulesInput,
  title,
  useWidth,
  without,
} from "./inputs.tsx";
import { LayoutEditor } from "./LayoutEditor.tsx";
import { TreeEditor, type TreeEditorProblem } from "./TreeEditor.tsx";
import { treeProblem, type Path } from "./tree-edit.ts";

export type Doc = Record<string, unknown>;
type Rec = Record<string, unknown>;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const moved = <T,>(list: readonly T[], at: number, by: number): T[] => {
  const next = [...list];
  [next[at], next[at + by]] = [next[at + by]!, next[at]!];
  return next;
};

export function CustomiseForm({
  project,
  feature,
  name,
}: {
  project: string;
  feature: string;
  name: string;
}) {
  const item = useCustomisation(project, feature, name);
  const Preview = useShellUi().previews.get(`${feature}.${name}`);
  // The edited document and the one it started from, to notice a change made elsewhere.
  const [draft, setDraft] = useState<{ doc: Doc; base: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // The node picked in a tree field, shared with the feature's preview.
  const [picked, setPicked] = useState<{ field: string; path: Path } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // The warning a save asks first, from the try verb's answer for that very draft.
  const [confirm, setConfirm] = useState<{
    doc: Doc;
    ask: NonNullable<TryResult["confirm"]>;
  } | null>(null);
  // Leaving the part (another part, project or page) with a draft asks first.
  useUnsavedSettings(draft !== null);
  const doc = draft?.doc ?? item?.document;
  const [tried, readAgain, answerFor] = useTry(item?.try, project, doc);
  // The draft checked as the server will check it, so what's wrong shows before Save.
  const problem = useMemo(
    () => (draft && item ? draftProblem(item, draft.doc) : null),
    [draft, item],
  );
  if (!item || !doc) return <Skeleton className="h-24" aria-label={`Loading ${name}`} />;

  const current = JSON.stringify(item.document);
  const changedElsewhere = draft !== null && draft.base !== current;
  const names: Names = { labels: item.labels, stale: new Set(item.stale) };
  const change = (next: Doc) => setDraft({ doc: next, base: draft?.base ?? current });
  const edit = (field: string, value: unknown) => change({ ...doc, [field]: value });
  const save = async (document: Doc | null) => {
    setSaving(true);
    setFailed(null);
    try {
      await callVerb("hub.customise", { project, feature, name, document });
      setDraft(null);
    } catch (error) {
      setFailed(message(error));
    } finally {
      setSaving(false);
    }
  };
  const fields = Object.entries(item.schema);
  const layout = fields.filter(([, kind]) => kind.kind === "conditions");
  const layouts = fields.flatMap(([field, kind]) =>
    kind.kind === "layout" ? [{ field, kind }] : [],
  );
  const others = fields.filter(([, kind]) => kind.kind !== "conditions" && kind.kind !== "layout");
  const result = tried.result;
  const offers = {
    tried: item.try !== undefined,
    picks: item.picks ?? {},
    labels: item.labels,
    pickLabels: item.pickLabels,
    hints: result?.hints ?? {},
    suggestions: result?.suggestions ?? {},
  };
  const warnings = (result?.problems ?? []).filter((p) => p.tone !== "info").length;
  const proposed =
    result?.proposed && JSON.stringify(result.proposed.document) !== JSON.stringify(doc)
      ? result.proposed
      : undefined;
  const onSave = async () => {
    if (!draft) return;
    if (item.try) {
      // Not the last answer shown, which may be for an earlier draft: this draft's own.
      setSaving(true);
      const answer = await answerFor(draft.doc);
      setSaving(false);
      if (answer?.confirm) return setConfirm({ doc: draft.doc, ask: answer.confirm });
    }
    await save(draft.doc);
  };
  const kindFields = others.map(([field, kind]) => (
    <KindField
      key={field}
      field={field}
      kind={kind}
      subjects={item.subjects}
      names={names}
      value={doc[field]}
      problem={problem?.field === field ? problem : null}
      labels={item.labels}
      selected={picked?.field === field ? picked.path : null}
      onSelect={(path) => setPicked(path ? { field, path } : null)}
      empty={
        item.presets ? (
          <PresetsMenu
            verb={item.presets}
            project={project}
            dirty={draft !== null}
            onPick={(document) => change(document)}
          />
        ) : undefined
      }
      onChange={(value) => edit(field, value)}
    />
  ));
  const treeField = fields.find(([, kind]) => kind.kind === "tree")?.[0];
  const treePick = picked && picked.field === treeField ? picked.path : undefined;
  const onPreviewSelect = treeField
    ? (path: readonly number[] | null) => setPicked(path ? { field: treeField, path } : null)
    : undefined;
  // A registration with no board of its own: the preview leads, over the whole width.
  const previewFirst = Preview && layout.length === 0 && layouts.length === 0;

  return (
    <section
      id={`customise-${feature}-${name}`}
      aria-label={item.label === item.name ? title(item.label) : item.label}
      className="@container flex min-w-0 flex-col gap-4"
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <Description text={item.description} />
        {!item.set && !draft && (
          <Badge variant="outline" title="This project hasn't changed it.">
            Default
          </Badge>
        )}
      </div>
      {item.setAside && (
        <Alert>
          <AlertDescription>{item.setAside}</AlertDescription>
        </Alert>
      )}
      {item.stale.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Marked <Gone /> names no longer exist; their entries show nothing until you change them.
        </p>
      )}
      {previewFirst && Preview && (
        <PreviewPane
          Preview={Preview}
          project={project}
          document={doc}
          wide
          capped={treeField !== undefined}
          selected={treePick}
          onSelect={onPreviewSelect}
        />
      )}
      <OffersContext.Provider value={offers}>
        {item.try ? (
          // The form takes two thirds, so a list of records keeps one row per record.
          <div className="grid min-w-0 gap-4 @3xl:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-4 @3xl:col-span-2">
              <TryLine state={tried} onReadAgain={readAgain} />
              {proposed && (
                <Alert>
                  <SparklesIcon />
                  <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="min-w-0 flex-1 text-foreground">{proposed.summary}</span>
                    <Button size="xs" variant="outline" onClick={() => change(proposed.document)}>
                      Review
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
              {kindFields}
              {result?.problems && result.problems.length > 0 && (
                <Problems id={`problems-${feature}-${name}`} problems={result.problems} />
              )}
            </div>
            <TryPreview state={tried} />
          </div>
        ) : (
          kindFields
        )}
      </OffersContext.Provider>
      {(layout.length > 0 || layouts.length > 0) && (
        <div
          className={cn(
            "min-w-0 gap-4",
            // A layout's preview takes the width of what it draws (a board's column is 18rem).
            layouts.length > 0 ? "flex flex-col @3xl:flex-row" : "grid @3xl:grid-cols-3",
          )}
        >
          <div
            className={cn(
              "flex min-w-0 flex-col gap-4",
              layouts.length > 0 ? "flex-1" : "@3xl:col-span-2",
            )}
          >
            {layouts.map(({ field, kind }) => (
              <LayoutEditor
                key={field}
                field={field}
                kind={kind}
                value={doc[field]}
                item={item}
                names={names}
                onChange={(rows) => edit(field, rows)}
              />
            ))}
            {layout.length > 0 && (
              <LayoutBoard fields={layout} doc={doc} item={item} names={names} onChange={change} />
            )}
          </div>
          {Preview && (
            <PreviewPane
              Preview={Preview}
              project={project}
              document={doc}
              selected={treePick}
              onSelect={onPreviewSelect}
              // Room for a board's column (w-72) inside its padding.
              className={layouts.length > 0 ? "w-full @3xl:w-78 @3xl:shrink-0" : undefined}
            />
          )}
        </div>
      )}
      {failed && <FieldError>{failed}</FieldError>}
      {problem &&
        (!problem.onCard ? (
          <p role="alert" className="text-sm text-status-danger">
            {problem.text}
          </p>
        ) : (
          <p className="text-sm text-status-danger">Fix {problem.where} before saving.</p>
        ))}
      {changedElsewhere && (
        <Alert>
          <AlertDescription>
            <p>Someone changed this while you edited it. Saving would overwrite their change.</p>
            <Button variant="outline" size="sm" onClick={() => setDraft(null)}>
              Reload their version
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {/* The actions stay in view at the foot of the scrolling page (the margins cover its padding). */}
      <div className="sticky -bottom-5 z-10 -mb-5 flex flex-wrap items-center gap-2 border-t bg-background pt-3 pb-5">
        <Button
          size="sm"
          disabled={!draft || saving || changedElsewhere || problem !== null}
          onClick={() => void onSave()}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
        {draft && !saving && (
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            Undo changes
          </Button>
        )}
        {warnings > 0 && (
          // Beside Save, where the decision is: the list itself may be scrolled away.
          <Button
            size="xs"
            variant="ghost"
            className="text-status-warning"
            onClick={() =>
              document
                .getElementById(`problems-${feature}-${name}`)
                ?.scrollIntoView({ block: "center" })
            }
          >
            <TriangleAlertIcon />
            {warnings} to check before you save
          </Button>
        )}
        {item.presets && (
          <PresetsMenu
            verb={item.presets}
            project={project}
            dirty={draft !== null}
            onPick={(document) => change(document)}
          />
        )}
        {item.set && <ResetButton label={item.label} onReset={() => void save(null)} />}
      </div>
      {confirm && (
        <AlertDialog open onOpenChange={(open) => !open && setConfirm(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{confirm.ask.title}</AlertDialogTitle>
              <AlertDialogDescription>{confirm.ask.description}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => void save(confirm.doc)}>
                {confirm.ask.action}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}

// --- A registration's try verb ----------------------------------------------------

type Tried = { result: TryResult | null; loading: boolean; failed: string | null };

/** Waits this long after an edit before asking the try verb about the draft. */
const TRY_AFTER_MS = 400;

/**
 * The try verb's answer for `doc`, asked again a moment after each edit;
 * `readAgain` asks it to read its source afresh; `answerFor` gives the
 * answer for one draft, asking now unless the latest answer is for it. Only
 * the latest answer counts, and only for this project.
 */
function useTry(verb: string | undefined, project: string, doc: Doc | undefined) {
  const [state, setState] = useState<Tried & { for: string }>({
    result: null,
    loading: verb !== undefined,
    failed: null,
    for: "",
  });
  const asked = useRef(0);
  const keyOf = (d: Doc) => `${project}\n${JSON.stringify(d)}`;
  const key = doc ? keyOf(doc) : "";
  const ask = (d: Doc, refresh: boolean): Promise<TryResult | null> => {
    if (!verb) return Promise.resolve(null);
    const n = ++asked.current;
    const asking = keyOf(d);
    setState((s) => ({ ...s, loading: true }));
    return callVerb<TryResult>(verb, {
      project,
      document: d,
      ...(refresh ? { refresh: true } : {}),
    }).then(
      (result) => {
        if (n === asked.current) setState({ result, loading: false, failed: null, for: asking });
        return result;
      },
      (error: unknown) => {
        if (n === asked.current)
          setState((s) => ({ ...s, loading: false, failed: message(error), for: asking }));
        return null;
      },
    );
  };
  useEffect(() => {
    if (!verb || !doc) return;
    const timer = setTimeout(() => void ask(doc, false), TRY_AFTER_MS);
    return () => clearTimeout(timer);
    // `ask` reads the draft through `key`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [verb, key]);
  // An answer for another project is no answer here.
  const own = state.for.startsWith(`${project}\n`);
  const shown: Tried = own ? state : { result: null, loading: true, failed: null };
  const answerFor = (d: Doc) =>
    !state.loading && state.for === keyOf(d) ? Promise.resolve(state.result) : ask(d, false);
  return [shown, () => doc && void ask(doc, true), answerFor] as const;
}

/** "Read from 5 of ENG's issues, 2 min ago · Read again", or why it couldn't read. */
function TryLine({ state, onReadAgain }: { state: Tried; onReadAgain: () => void }) {
  const { result, loading, failed } = state;
  const error = result?.error;
  const readAgain = (
    <Button variant="ghost" size="xs" disabled={loading} onClick={onReadAgain}>
      {loading ? <Spinner /> : <RefreshCwIcon />}
      Read again
    </Button>
  );
  if (error || failed) {
    return (
      // Not a failure of the form: it edits and saves as usual, without samples.
      <Alert>
        <TriangleAlertIcon className="text-status-warning" />
        <AlertTitle>{error?.message ?? failed}</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-x-3">
          {error?.action && <span>{error.action}</span>}
          {readAgain}
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <p className="flex min-h-7 flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
      {result?.summary ? (
        <span>
          {result.summary}
          {result.readAt && `, ${agoText(result.readAt)}`}
        </span>
      ) : (
        <span>Reading samples…</span>
      )}
      {readAgain}
    </p>
  );
}

const agoText = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};

const PROBLEM_ICON = { info: InfoIcon, warning: TriangleAlertIcon, danger: CircleAlertIcon };
const PROBLEM_CLASS = {
  info: "text-muted-foreground",
  warning: "text-status-warning",
  danger: "text-status-danger",
};

/** What the draft would do wrong: they warn, and Save stays open. */
function Problems(props: { id: string; problems: NonNullable<TryResult["problems"]> }) {
  const { problems } = props;
  const id = useId();
  return (
    <section
      id={props.id}
      aria-labelledby={id}
      className="flex flex-col gap-1.5 rounded-lg border p-3"
    >
      <p id={id} className="text-sm font-medium">
        Before you save
      </p>
      <ul className="flex flex-col gap-1.5">
        {problems.map((p, i) => {
          const Icon = PROBLEM_ICON[p.tone];
          return (
            <li key={i} className="flex gap-2 text-sm">
              <Icon className={cn("mt-0.5 size-4 shrink-0", PROBLEM_CLASS[p.tone])} aria-hidden />
              <span>{p.message}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The try verb's preview: one block of plain rows per sample, drawn by core. */
function TryPreview({ state }: { state: Tried }) {
  const id = useId();
  const { result } = state;
  return (
    <section
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-2 self-start rounded-lg border bg-muted/30 p-3 @3xl:sticky @3xl:top-0"
    >
      <p id={id} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {result?.previewTitle ?? "Preview"}
      </p>
      {!result ? (
        <Skeleton className="h-32" aria-label="Loading the preview" />
      ) : !result.preview || result.preview.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing to show yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {result.preview.map((block, i) => (
            <li key={i} className="flex flex-col gap-1.5 rounded-md border bg-card p-2.5">
              <p className="truncate text-sm font-medium" title={block.title}>
                {block.title}
              </p>
              <dl className="grid grid-cols-3 gap-x-3 gap-y-1 text-xs">
                {block.rows.map((row) => (
                  <Fragment key={row.label}>
                    <dt className="truncate text-muted-foreground" title={row.label}>
                      {row.label}
                    </dt>
                    <dd
                      className={cn(
                        "col-span-2 min-w-0 break-words",
                        row.tone && row.tone !== "neutral" && TONE_TEXT[row.tone],
                      )}
                    >
                      {row.value}
                      {row.now !== undefined && (
                        <span className="block text-muted-foreground">now: {row.now}</span>
                      )}
                    </dd>
                  </Fragment>
                ))}
              </dl>
              {block.note && <p className="text-xs text-muted-foreground">{block.note}</p>}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Shows your changes before you save them.</p>
    </section>
  );
}

const TONE_TEXT: Record<Tone, string> = {
  neutral: "",
  info: "text-status-info",
  success: "text-status-success",
  warning: "text-status-warning",
  danger: "text-status-danger",
  waiting: "text-status-waiting",
};

/** A list of records with three columns or more stacks each record below this width per column (px). */
const COLUMN_PX = 140;

/** An enum with one value: nothing to choose. */
const fixedEnum = (kind: FlatKind) => kind.kind === "enum" && kind.values.length === 1;

/** Longer than about two lines: shown clamped, with a toggle for the rest. */
const LONG = 160;

/**
 * The registration's description: written for the lead too, it can run long,
 * so past two lines it folds, and the editor stays in view.
 */
function Description({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > LONG;
  return (
    <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
      <p
        className={cn("text-sm text-muted-foreground", long && !all && "line-clamp-2")}
        title={long && !all ? text : undefined}
      >
        {text}
      </p>
      {long && (
        <Button
          variant="link"
          size="xs"
          className="h-auto px-0 text-muted-foreground"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Less" : "More about this"}
        </Button>
      )}
    </div>
  );
}

function PreviewPane(
  props: CustomisationPreviewProps & {
    Preview: ComponentType<CustomisationPreviewProps>;
    className?: string;
    /** Over the form's whole width, above its fields: it scrolls with the page. */
    wide?: boolean;
    /** Kept short, so the editor under it stays in view: it scrolls inside. */
    capped?: boolean;
  },
) {
  const { Preview, project, document, wide = false, capped = false, selected, onSelect } = props;
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-lg border bg-muted/30 p-3",
        !wide && "self-start @3xl:sticky @3xl:top-0",
        props.className,
      )}
    >
      <p id={id} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Preview
      </p>
      <div className={cn(capped && "max-h-64 overflow-auto")}>
        <PreviewBoundary document={document}>
          <Preview project={project} document={document} selected={selected} onSelect={onSelect} />
        </PreviewBoundary>
      </div>
      <p className="text-xs text-muted-foreground">Shows your changes before you save them.</p>
    </section>
  );
}

/** A preview that throws on an odd draft says so in its box; the form and the draft stay. */
class PreviewBoundary extends Component<
  { children: ReactNode; document: unknown },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  // A new draft tries again, without remounting the preview on every edit.
  componentDidUpdate(prev: { document: unknown }) {
    if (this.state.failed && prev.document !== this.props.document)
      this.setState({ failed: false });
  }
  render() {
    return this.state.failed ? (
      <p className="text-sm text-muted-foreground">The preview can't draw this draft.</p>
    ) : (
      this.props.children
    );
  }
}

function ResetButton({ label, onReset }: { label: string; onReset: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="ghost" className="ml-auto">
          Reset to default
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reset {label} to the default?</AlertDialogTitle>
          <AlertDialogDescription>
            This project's own document is removed and the feature's default applies.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onReset}>Reset</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// --- Flat kinds and records ----------------------------------------------------

function KindField(props: {
  field: string;
  kind: Kind;
  /** What a rules field's conditions may test. */
  subjects: Subject[];
  names: Names;
  value: unknown;
  /** What the live check found wrong in this field, if anything. */
  problem: DraftProblem | null;
  /** For a tree: names of subjects, the node picked, what the empty tree shows. */
  labels: Record<string, string>;
  selected: Path | null;
  onSelect: (path: Path | null) => void;
  empty?: ReactNode;
  onChange: (value: unknown) => void;
}) {
  const { field, kind, subjects, names, value, problem, onChange } = props;
  const id = useId();
  const label = kind.label ?? title(field);
  const described = kind.description && <FieldDescription>{kind.description}</FieldDescription>;
  if (kind.kind === "rules") {
    return (
      <FieldSet className="min-w-0 gap-1.5">
        <FieldLegend variant="label" className="mb-0">
          {label}
        </FieldLegend>
        {described}
        <RulesInput
          label={label}
          words={kind}
          value={value}
          subjects={subjects}
          names={names}
          onChange={onChange}
        />
      </FieldSet>
    );
  }
  if (kind.kind === "tree") {
    return (
      <FieldSet className="min-w-0 gap-1.5">
        <FieldLegend variant="label" className="mb-0">
          {label}
        </FieldLegend>
        {described}
        <TreeEditor
          field={field}
          label={label}
          kind={kind}
          value={value}
          subjects={subjects}
          names={names}
          labels={props.labels}
          problem={problem?.tree ?? null}
          selected={props.selected}
          onSelect={props.onSelect}
          empty={props.empty}
          onChange={onChange}
        />
      </FieldSet>
    );
  }
  if (kind.kind !== "records" && kind.kind !== "conditions" && kind.kind !== "layout") {
    return (
      <Field orientation={kind.kind === "boolean" ? "horizontal" : "vertical"} className="gap-1.5">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        {described}
        <FlatInput
          id={id}
          kind={kind}
          value={value}
          label={label}
          path={field}
          onChange={onChange}
        />
      </Field>
    );
  }
  if (kind.kind !== "records") return null;
  return (
    <FieldSet className="min-w-0 gap-1.5">
      <FieldLegend variant="label" className="mb-0">
        {label}
      </FieldLegend>
      {described}
      <RecordGrid
        field={field}
        label={label}
        kind={kind}
        value={asList(value)}
        subjects={subjects}
        names={names}
        problem={problem}
        onChange={onChange}
      />
    </FieldSet>
  );
}

/** A new record: each field's blank, its key a name no record has yet ("New 2"). */
function blankRecord(
  kind: Extract<Kind, { kind: "records" }>,
  field: string,
  records: readonly Rec[],
  picks: Record<string, string[]>,
  set: Rec = {},
): Rec {
  const record = Object.fromEntries(
    Object.entries(kind.fields).map(([key, f]) => [key, blank(f, picks[`${field}.${key}`])]),
  );
  const key = kind.key;
  const keyKind = key ? kind.fields[key] : undefined;
  // A free text key gets a fresh name; a `name`-format key is left for the person to fill.
  if (key && keyKind?.kind === "text" && keyKind.format === undefined && !(key in set)) {
    const taken = new Set(records.map((r) => r[key]));
    let n = records.length + 1;
    while (taken.has(`New ${n}`)) n++;
    record[key] = `New ${n}`;
  }
  return { ...record, ...set };
}

type RecordsProps = {
  field: string;
  label: string;
  kind: Extract<Kind, { kind: "records" }>;
  value: Rec[];
  subjects: Subject[];
  names: Names;
  problem: DraftProblem | null;
  onChange: (v: Rec[]) => void;
};

/** What the live check found: the reason in words, and where (a field, and a record in it). */
type DraftProblem = {
  field: string;
  record: number | null;
  /** Shown on its record's card (records holding a rule); else in full above Save. */
  onCard: boolean;
  /** "Columns 2 (Review)", or the field's label. */
  where: string;
  text: string;
  /** A tree's node the check names, for the editor to mark. */
  tree?: TreeEditorProblem;
};

/**
 * The draft checked as the server checks a write (core's own `checkDocument`),
 * its path put in words: `columns[1].when[0][2]: …` reads "Columns 2 (Review),
 * rule 1, condition 3: …". Null when it fits.
 */
function draftProblem(item: CustomisationItem, doc: Doc): DraftProblem | null {
  const bytes = documentBytes(doc);
  if (bytes > MAX_DOCUMENT_BYTES) {
    const text = `Too big to save (${bytes} of ${MAX_DOCUMENT_BYTES} bytes): remove entries or rules.`;
    return { field: "", record: null, onCard: false, where: "", text };
  }
  const checked = checkDocument(
    { name: item.name, description: item.description, schema: item.schema, default: item.default },
    doc,
    {
      parts: item.parts,
      subjects: item.subjects,
      labels: item.labels,
      ...(item.picks ? { picks: item.picks } : {}),
      ...(item.partTypes ? { partTypes: item.partTypes } : {}),
    },
    "write",
  );
  if (checked.ok) return null;
  const match = /^([A-Za-z0-9_]+)((?:\[\d+\]|\.[A-Za-z0-9_]+)*): (.*)$/s.exec(checked.reason);
  if (!match) return { field: "", record: null, onCard: false, where: "", text: checked.reason };
  const [, field, path, why] = match as unknown as [string, string, string, string];
  const kind = item.schema[field];
  const label = kind?.label ?? title(field);
  const steps = [...path.matchAll(/\[(\d+)\]|\.([A-Za-z0-9_]+)/g)].map((m) =>
    m[1] !== undefined ? Number(m[1]) : m[2]!,
  );
  if (kind?.kind === "tree") {
    const found = treeProblem(checked.reason, field);
    if (found) {
      const sub = found.key ? treeFields(kind)[found.key] : undefined;
      const parts = [found.where || label];
      if (sub?.kind === "rules") {
        if (found.rule !== null) parts.push(`rule ${found.rule + 1}`);
        if (found.condition !== null) parts.push(`condition ${found.condition + 1}`);
      } else if (sub) parts.push(sub.label ?? title(found.key!));
      const text = `${parts.join(", ")}: ${found.why}`;
      const located = found.path !== null;
      return {
        field,
        record: null,
        onCard: located,
        where: found.where || label,
        text,
        tree: { ...found, text },
      };
    }
  }
  if (kind?.kind !== "records" || typeof steps[0] !== "number")
    return {
      field,
      record: null,
      onCard: false,
      where: label,
      text: `${label}${path}: ${why}`,
    };
  const record = steps[0];
  const rec = asList<Rec>(doc[field])[record];
  const named =
    kind.key && typeof rec?.[kind.key] === "string" ? ` (${rec[kind.key] as string})` : "";
  const where = `${label} ${record + 1}${named}`;
  const key = steps[1];
  const sub = typeof key === "string" ? kind.fields[key] : undefined;
  const parts = [where];
  if (sub) parts.push(sub.label ?? title(key as string));
  return { field, record, onCard: false, where, text: `${parts.join(", ")}: ${why}` };
}

type Preset = { name: string; label: string; description?: string; document: Doc };

/** The registration's presets: whole documents to start the draft from, asked of its verb when opened. */
function PresetsMenu(props: {
  verb: string;
  project: string;
  dirty: boolean;
  onPick: (document: Doc) => void;
}) {
  const { verb, project, dirty, onPick } = props;
  const [presets, setPresets] = useState<Preset[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [asking, setAsking] = useState<Preset | null>(null);
  const load = () => {
    setFailed(null);
    callVerb<{ presets: Preset[] }>(verb, { project }).then(
      (out) => setPresets(out.presets),
      (error: unknown) => setFailed(message(error)),
    );
  };
  // The confirm opens once the menu has closed, so it doesn't inherit the menu's pointer lock.
  const pick = (p: Preset) => (dirty ? setTimeout(() => setAsking(p), 0) : onPick(p.document));
  return (
    <>
      <DropdownMenu onOpenChange={(open) => open && load()}>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline">
            <SparklesIcon />
            Presets
            <ChevronDownIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-80">
          <DropdownMenuLabel>Start from a preset</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {failed ? (
            <p className="px-2 py-1.5 text-sm text-status-danger">{failed}</p>
          ) : presets === null ? (
            <p className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground">
              <Spinner /> Loading…
            </p>
          ) : (
            presets.map((p) => (
              <DropdownMenuItem
                key={p.name}
                className="flex flex-col items-start gap-0.5"
                onSelect={() => pick(p)}
              >
                <span>{p.label}</span>
                {p.description && (
                  <span className="text-xs text-muted-foreground">{p.description}</span>
                )}
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {asking && (
        <AlertDialog open onOpenChange={(open) => !open && setAsking(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Replace your changes with {asking.label}?</AlertDialogTitle>
              <AlertDialogDescription>
                The draft becomes the preset; nothing is saved until you save.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => onPick(asking.document)}>Replace</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

/** Records of flat values as a grid. */
function RecordGrid(props: RecordsProps) {
  const { field, label, kind, value, onChange } = props;
  const offers = useContext(OffersContext);
  const all = Object.entries(kind.fields) as [string, FlatKind][];
  // A one-value enum gets no column: it reads once, under the list.
  const fields = all.filter(([, f]) => !fixedEnum(f));
  const fixed = all.filter(([, f]) => fixedEnum(f));
  const set = (i: number, key: string, v: unknown) =>
    onChange(value.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
  // Too narrow for a column per field (a phone, three fields or more): one block per record.
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const width = useWidth(box);
  const stacked = fields.length > 2 && width > 0 && width < fields.length * COLUMN_PX;
  const controls = (i: number, what: string) => (
    <span className="flex shrink-0 items-center">
      <Tiny
        label={`Move ${what} up`}
        off={i === 0}
        run={() => onChange(moved(value, i, -1))}
        icon={ArrowUpIcon}
      />
      <Tiny
        label={`Move ${what} down`}
        off={i === value.length - 1}
        run={() => onChange(moved(value, i, 1))}
        icon={ArrowDownIcon}
      />
      <Tiny label={`Remove ${what}`} run={() => onChange(without(value, i))} icon={XIcon} />
    </span>
  );
  // One column per field (text grows, the rest fit their content), then the row's controls.
  const columns = {
    gridTemplateColumns: [
      ...fields.map(([, f]) =>
        f.kind === "text" ? "minmax(3rem, 1fr)" : f.kind === "pick" ? "minmax(7rem, 1fr)" : "auto",
      ),
      "auto",
    ].join(" "),
  };
  return (
    <>
      <div ref={setBox} />
      {fixed.length > 0 && value.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {fixed
            .map(
              ([key, f]) =>
                `${f.label ?? title(key)}: ${title(f.kind === "enum" ? f.values[0]! : "")}`,
            )
            .join(" · ")}{" "}
          for each.
        </p>
      )}
      {value.length === 0 ? (
        <p className="text-sm text-muted-foreground">None yet.</p>
      ) : stacked ? (
        <ul className="flex flex-col gap-2">
          {value.map((record, i) => {
            const what = `${label} ${i + 1}`;
            return (
              <li key={i} className="flex flex-col gap-1.5 rounded-md border p-2">
                {fields.map(([key, flat]) => (
                  <div key={key} className="grid grid-cols-3 items-center gap-2">
                    <span className="truncate text-xs text-muted-foreground" aria-hidden>
                      {flat.label ?? title(key)}
                    </span>
                    <div className="col-span-2 flex min-w-0 *:w-full">
                      <FlatInput
                        kind={flat}
                        value={record[key]}
                        label={`${what} ${flat.label ?? key}`}
                        path={`${field}.${key}`}
                        onChange={(v) => set(i, key, v)}
                      />
                    </div>
                  </div>
                ))}
                <div className="flex justify-end">{controls(i, what)}</div>
              </li>
            );
          })}
        </ul>
      ) : (
        // One grid for the header and every row, so the columns line up; it scrolls sideways
        // when narrow, never down (a control's few px past its row would make it a second
        // scroller inside the page's).
        <div
          className="grid items-center gap-x-2 gap-y-1.5 overflow-x-auto overflow-y-hidden"
          style={columns}
        >
          {fields.map(([key, f]) => (
            <span key={key} className="truncate text-xs text-muted-foreground" aria-hidden>
              {f.label ?? title(key)}
            </span>
          ))}
          <span />
          {value.map((record, i) => {
            const what = `${label} ${i + 1}`;
            return (
              // Records have no id of their own; their place is their key while editing.
              // Each input names its record and field ("States 2 Name"), so no wrapper is needed.
              <Fragment key={i}>
                {fields.map(([key, flat]) => (
                  <FlatInput
                    key={key}
                    kind={flat}
                    value={record[key]}
                    label={`${what} ${flat.label ?? key}`}
                    path={`${field}.${key}`}
                    onChange={(v) => set(i, key, v)}
                  />
                ))}
                {controls(i, what)}
              </Fragment>
            );
          })}
        </div>
      )}
      <Button
        variant="outline"
        size="xs"
        className="self-start"
        aria-label={`Add to ${label}`}
        onClick={() => onChange([...value, blankRecord(kind, field, value, offers.picks)])}
      >
        <PlusIcon />
        Add
      </Button>
      {fields.map(([key, flat]) =>
        flat.kind === "pick" ? (
          <SampleValues
            key={key}
            path={`${field}.${key}`}
            label={flat.label ?? title(key)}
            onAdd={(name) =>
              onChange([...value, blankRecord(kind, field, value, offers.picks, { [key]: name })])
            }
          />
        ) : null,
      )}
    </>
  );
}

/**
 * Every name a pick in this list offers, with what the try verb's samples
 * hold for it, folded: "What the samples hold". Each adds a record with it.
 */
function SampleValues(props: { path: string; label: string; onAdd: (name: string) => void }) {
  const { path, label, onAdd } = props;
  const offers = useContext(OffersContext);
  const hints = offers.hints[path];
  const [open, setOpen] = useState(false);
  if (!hints) return null;
  const names = (offers.picks[path] ?? []).filter((n) => hints[n]);
  const held = names.filter((n) => !hints[n]!.muted);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="xs" className="-ml-2 text-muted-foreground">
          <ChevronDownIcon className={cn("transition-transform", open && "rotate-180")} />
          What the samples hold: {label} ({held.length} of {names.length} with a value)
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="flex flex-col divide-y rounded-md border text-sm">
          {names.map((n) => (
            <li key={n} className="flex items-center gap-2 px-2 py-1">
              <span className="flex min-w-0 flex-1 flex-col">
                <span>
                  {offers.labels[n] ?? n} <span className="text-xs text-muted-foreground">{n}</span>
                </span>
                <span
                  className={cn(
                    "truncate text-xs text-muted-foreground",
                    hints[n]!.muted && "italic opacity-70",
                  )}
                >
                  {hints[n]!.text}
                </span>
              </span>
              {!hints[n]!.muted && (
                <Button variant="ghost" size="xs" onClick={() => onAdd(n)}>
                  <PlusIcon />
                  Use
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
