// The range: Today, 7 days, 30 days, or Custom… (two dates in a popover). A
// stretch dragged on the timeline also becomes a custom range.

import {
  Button,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ToggleGroup,
  ToggleGroupItem,
} from "@dev-hub/core/ui";
import { CalendarIcon } from "lucide-react";
import { useState } from "react";
import { dayKey, localDate, MAX_RANGE_DAYS, type RangeKey } from "../aggregate.ts";
import { shortDate, when } from "./format.ts";

const KEYS: { key: Exclude<RangeKey, "custom">; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" },
];

export function RangePicker({
  range,
  span,
  onRange,
  onCustom,
}: {
  range: RangeKey;
  /** The range shown, in epoch ms, for the custom button's label and the dates' defaults. */
  span: { from: number; to: number };
  onRange: (key: Exclude<RangeKey, "custom">) => void;
  onCustom: (from: string, to: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={range === "custom" ? "" : range}
        onValueChange={(v) => v && onRange(v as Exclude<RangeKey, "custom">)}
        aria-label="Range"
      >
        {KEYS.map((k) => (
          <ToggleGroupItem key={k.key} value={k.key} className="px-2.5">
            {k.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <CustomRange range={range} span={span} onCustom={onCustom} />
    </div>
  );
}

function customLabel(span: { from: number; to: number }) {
  const exact = (t: number) => new Date(t).getHours() !== 0 || new Date(t).getMinutes() !== 0;
  if (exact(span.from) || exact(span.to))
    return `${when(span.from, Date.now())} – ${when(span.to, Date.now())}`;
  const last = span.to - 1;
  return dayKey(span.from) === dayKey(last)
    ? shortDate(span.from)
    : `${shortDate(span.from)} – ${shortDate(last)}`;
}

function CustomRange({
  range,
  span,
  onCustom,
}: {
  range: RangeKey;
  span: { from: number; to: number };
  onCustom: (from: string, to: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const days = from && to ? Math.round((localDate(to) - localDate(from)) / 86_400_000) + 1 : 0;
  const tooLong = days > MAX_RANGE_DAYS;
  const valid = from !== "" && to !== "" && from <= to && !tooLong;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setFrom(dayKey(span.from));
          setTo(dayKey(span.to - 1));
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant={range === "custom" ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={range === "custom"}
          className="max-w-56 min-w-0"
        >
          <CalendarIcon />
          <span className="truncate">{range === "custom" ? customLabel(span) : "Custom…"}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64">
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            onCustom(from, to);
            setOpen(false);
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="dashboard-from">From</Label>
            <Input
              id="dashboard-from"
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="dashboard-to">To (included)</Label>
            <Input
              id="dashboard-to"
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {tooLong
              ? `That is ${days} days; a range is at most ${MAX_RANGE_DAYS}.`
              : `Up to ${MAX_RANGE_DAYS} days. History is kept for about 60 days.`}
          </p>
          <Button type="submit" size="sm" disabled={!valid}>
            Show
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
