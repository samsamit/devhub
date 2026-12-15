// An inline rename field: Enter or leaving the field saves, Escape cancels.

import { Input, cn } from "@dev-hub/core/ui";
import { useRef, useState } from "react";

export function RenameField({
  initial,
  label,
  onDone,
  className,
}: {
  initial: string;
  /** The field's accessible name, e.g. "Rename session". */
  label: string;
  /** Called once: with the new text to save, or null when cancelled or unchanged. */
  onDone: (value: string | null) => void;
  className?: string;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = value.trim().replace(/\s+/g, " ");
    onDone(save && next !== initial ? next : null);
  };
  return (
    <Input
      autoFocus
      aria-label={label}
      value={value}
      maxLength={200}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") {
          e.stopPropagation();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
      className={cn("h-7 min-w-0 flex-1 px-1.5 text-sm", className)}
    />
  );
}
