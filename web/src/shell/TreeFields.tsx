// The fields of the node picked in the tree editor: its own fields only
// (all nodes', and a branch's or a leaf's), each through the record card's inputs.

import type { Subject, TreeKind } from "@dev-hub/core/client";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  type ConditionNames as Names,
} from "@dev-hub/core/ui";
import { useEffect, useId, useRef } from "react";
import { FlatInput, RulesInput, title } from "./inputs.tsx";
import {
  fieldsOf,
  labelOf,
  samePath,
  type Node,
  type Path,
  type TreeEditorProblem,
} from "./tree-edit.ts";

// ---- The fields of the picked node ----------------------------------------------------------

export function NodeFields(props: {
  field: string;
  kind: TreeKind;
  node: Node;
  path: Path;
  subjects: Subject[];
  names: Names;
  labels: Record<string, string>;
  problem: TreeEditorProblem | null;
  /** Going in on a narrow page: focus lands on the heading. */
  focusHeading: boolean;
  onChange: (key: string, value: unknown) => void;
}) {
  const { field, kind, node, path, subjects, names, problem, focusHeading, onChange } = props;
  const id = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusHeading) headingRef.current?.focus();
  }, [focusHeading]);
  const mine = problem?.path && samePath(problem.path, path) ? problem : null;
  const heading = labelOf(kind, node);
  return (
    <section aria-label={`${heading}: fields`} className="flex min-w-0 flex-col gap-3">
      <h4
        ref={headingRef}
        tabIndex={-1}
        className="truncate text-sm font-medium outline-none"
        title={heading}
      >
        {heading}
      </h4>
      {mine && mine.key === null && (
        <p role="alert" className="text-sm text-status-danger">
          {mine.text}
        </p>
      )}
      {Object.entries(fieldsOf(kind, node)).map(([key, f]) => {
        const label = f.label ?? title(key);
        const bad = mine && mine.key === key ? mine : null;
        const described = f.description && <FieldDescription>{f.description}</FieldDescription>;
        if (f.kind === "rules") {
          return (
            <FieldSet key={`${path.join(".")}:${key}`} className="min-w-0 gap-1.5">
              <FieldLegend variant="label" className="mb-0">
                {label}
              </FieldLegend>
              {described}
              <RulesInput
                label={label}
                words={f}
                value={node[key]}
                subjects={subjects}
                names={names}
                onChange={(v) => onChange(key, v)}
              />
              {bad && <FieldError>{bad.text}</FieldError>}
            </FieldSet>
          );
        }
        const inputId = `${id}-${key}`;
        // The input is off while another field of the node holds one of the values the kind names.
        const dep = "disabledWhile" in f ? f.disabledWhile : undefined;
        const off = dep !== undefined && dep.is.includes(String(node[dep.field]));
        return (
          <Field
            key={`${path.join(".")}:${key}`}
            orientation={f.kind === "boolean" ? "horizontal" : "vertical"}
            className="gap-1.5"
          >
            <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
            {described}
            <fieldset disabled={off} className="contents">
              <FlatInput
                id={inputId}
                kind={f}
                value={node[key]}
                label={label}
                path={`${field}.${key}`}
                onChange={(v) => onChange(key, v)}
              />
            </fieldset>
            {off && dep?.why && <FieldDescription>{dep.why}</FieldDescription>}
            {bad && <FieldError>{bad.text}</FieldError>}
          </Field>
        );
      })}
    </section>
  );
}
