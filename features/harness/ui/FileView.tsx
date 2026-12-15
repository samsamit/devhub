// The `harness.file` view: one skill, agent or rule as Claude Code reads it:
// where it comes from, its problems, then the file in the shared Markdown
// viewer (Preview with the frontmatter as a header, or Code). Files in
// the user's, the project's or the local scope can be edited in place
// (harness.write) and deleted after a confirmation (harness.delete).

import { closeView, type PaneId } from "@dev-hub/core/client";
import {
  Alert,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  AlertDescription,
  AlertTitle,
  FieldError,
  MarkdownViewer,
} from "@dev-hub/core/ui";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { parseFrontmatter } from "../frontmatter.ts";
import { baseName, inProject, isWritable, shortPath } from "./format.ts";
import { useAction, useHarnessChanges, useVerb } from "./load.ts";
import { Clipped, LoadError, OverriddenBadge, RowsSkeleton, ScopeBadge } from "./parts.tsx";
import type { HarnessRead } from "./types.ts";

export function FileView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  // Another file in the same pane starts fresh: not in edit mode, nothing carried over.
  return <OneFile key={`${params.projectId}:${params.path}`} params={params} pane={pane} />;
}

function OneFile({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const projectId = params.projectId ?? "";
  const path = params.path ?? "";
  const [read, reload] = useVerb<HarnessRead>("harness.read", { projectId, path });
  const [projects] = useVerb<{ projects: Project[] }>("projects.list", {});
  const project =
    projects.state === "ready" ? projects.data.projects.find((p) => p.id === projectId) : undefined;
  const [editing, setEditing] = useState(false);
  const closed = useRef(false);
  const close = () => {
    // The delete button and its event both close; only the first may.
    if (!closed.current) closeView(pane, { replace: true });
    closed.current = true;
  };
  useHarnessChanges((change) => {
    // While editing, a reload would swap the text under the user; Save then refuses it.
    if (editing) return;
    // A deleted skill reports its folder.
    const gone = change?.change === "deleted" && (path + "/").startsWith(change.path + "/");
    if (gone) close();
    else if (!change || change.path === path) reload();
  });

  return (
    <div className="@container h-full min-h-0 overflow-y-auto">
      <div className="mx-auto flex max-w-content flex-col gap-4 p-4 @lg:p-6">
        {read.state === "loading" && <RowsSkeleton label="Loading the file" />}
        {read.state === "error" && (
          <LoadError
            title="Couldn't read the file"
            message={forPeople(read.message, project)}
            retry={reload}
            close={close}
          />
        )}
        {read.state === "ready" &&
          (editing ? (
            <Editor
              projectId={projectId}
              project={project}
              read={read.data}
              done={() => {
                setEditing(false);
                reload();
              }}
            />
          ) : (
            <FileBody
              read={read.data}
              project={project}
              actions={
                isWritable(read.data.file.scope) && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                      <PencilIcon />
                      Edit
                    </Button>
                    <DeleteFile projectId={projectId} read={read.data} deleted={close} />
                  </>
                )
              }
            />
          ))}
      </div>
    </div>
  );
}

type Project = { id: string; name: string; path: string };

/** A refusal as people read it: the path from the project's name, without the hint for agents. */
const forPeople = (message: string, project?: Project) => {
  const text = message.replace(/ \(harness\.list lists them\)/, "");
  return project ? inProject(text, project) : text;
};

function FileHeader({
  read,
  project,
  actions,
}: {
  read: HarnessRead;
  /** The file's project, for writing its path short; undefined until loaded. */
  project?: Project;
  actions?: ReactNode;
}) {
  const { file } = read;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-64 items-center gap-2">
        <ScopeBadge scope={file.scope} />
        {file.shadowedBy && <OverriddenBadge />}
        <Clipped
          text={shortPath(file.path, project)}
          className="font-mono text-xs text-muted-foreground"
        />
      </div>
      {actions && <div className="ms-auto flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );
}

function FileBody({
  read,
  project,
  actions,
}: {
  read: HarnessRead;
  project?: Project;
  actions?: ReactNode;
}) {
  const { file, frontmatter, body } = read;
  return (
    <>
      <FileHeader read={read} project={project} actions={actions} />
      {file.shadowedBy && (
        <p className="text-sm text-muted-foreground">
          Claude uses another {file.kind} of this name instead:{" "}
          <span className="font-mono text-xs wrap-anywhere">{file.shadowedBy}</span>
        </p>
      )}
      {file.problems.length > 0 && (
        <Alert>
          <AlertTitle>
            {file.problems.length === 1 ? "1 problem" : `${file.problems.length} problems`}
          </AlertTitle>
          <AlertDescription>
            <ul className="list-disc ps-4">
              {file.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <MarkdownViewer
        source={read.content}
        frontmatter={frontmatter}
        body={frontmatter ? body : read.content}
        label={baseName(file.path)}
        // Frontmatter that doesn't parse would preview as Markdown (a rule, a heading): open on Code.
        defaultMode={!frontmatter && hasFrontmatterBlock(read.content) ? "code" : "preview"}
      />
    </>
  );
}

/** Whether `text` starts with a frontmatter block, parsed or not. */
const hasFrontmatterBlock = (text: string) => /^---[ \t]*\r?\n/.test(text);

/**
 * The whole file in a text box, with a preview; Save writes it if nobody
 * changed the file since it was read.
 */
function Editor({
  projectId,
  project,
  read,
  done,
}: {
  projectId: string;
  project?: Project;
  read: HarnessRead;
  done: () => void;
}) {
  const [text, setText] = useState(read.content);
  const parsed = useMemo(() => parseFrontmatter(text), [text]);
  const { busy, error, run } = useAction();
  const save = async () => {
    const saved = await run("harness.write", {
      projectId,
      path: read.file.path,
      content: text,
      previous: read.content,
    });
    if (saved) done();
  };
  return (
    <>
      <FileHeader
        read={read}
        project={project}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={done} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" onClick={save} disabled={busy || text === read.content}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </>
        }
      />
      {error && <FieldError>{error}</FieldError>}
      <MarkdownViewer
        source={text}
        frontmatter={parsed.frontmatter}
        body={parsed.frontmatter ? parsed.body : text}
        label={baseName(read.file.path)}
        onSourceChange={setText}
      />
      {parsed.problems.length > 0 && (
        <p className="text-xs text-status-warning">
          {parsed.problems.map((p) => `${p.charAt(0).toUpperCase()}${p.slice(1)}.`).join(" ")}
        </p>
      )}
      {WIDENING_NOTE[read.file.kind] && (
        <p className="text-xs text-muted-foreground">{WIDENING_NOTE[read.file.kind]}</p>
      )}
    </>
  );
}

const WIDENING_NOTE: Record<HarnessRead["file"]["kind"], string | null> = {
  skill: "allowed-tools and hooks widen what Claude may do; agents can't change them, only you.",
  agent:
    "tools, disallowedTools, permissionMode, hooks and mcpServers widen what the agent may do; " +
    "agents can't change them, only you.",
  rule: null,
};

const DELETE_TEXT: Record<HarnessRead["file"]["kind"], string> = {
  skill: "The skill's whole folder goes: its SKILL.md and every file beside it.",
  agent: "The agent's file goes.",
  rule: "The rule's file goes; Claude stops reading it.",
};

function DeleteFile({
  projectId,
  read,
  deleted,
}: {
  projectId: string;
  read: HarnessRead;
  deleted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { busy, error, run, clear } = useAction();
  const confirm = async (event: MouseEvent) => {
    event.preventDefault(); // Keep the dialog open until the verb answers.
    if (await run("harness.delete", { projectId, path: read.file.path })) {
      setOpen(false);
      deleted();
    }
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) clear();
      }}
    >
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Trash2Icon />
          Delete
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {read.file.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {DELETE_TEXT[read.file.kind]} There is no undo in dev-hub; git may still have it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{read.file.path}</p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={confirm}>
            {busy ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
