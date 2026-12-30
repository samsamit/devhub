// dev-hub's UI kit (D14): shadcn components plus the capped custom pieces.
// Feature UI imports components from here and nowhere else.

export { cn, PAGE_COLUMN } from "./lib/utils.ts";
export { Badge, badgeVariants } from "./components/badge.tsx";
export { Button, buttonVariants } from "./components/button.tsx";
export { Alert, AlertAction, AlertDescription, AlertTitle } from "./components/alert.tsx";
export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "./components/alert-dialog.tsx";
export {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "./components/empty.tsx";
export { Input } from "./components/input.tsx";
export { Skeleton } from "./components/skeleton.tsx";
export { Label } from "./components/label.tsx";
export { Checkbox } from "./components/checkbox.tsx";
export { Switch } from "./components/switch.tsx";
export { Slider } from "./components/slider.tsx";
export { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./components/resizable.tsx";
export { usePanelRef, type PanelImperativeHandle } from "react-resizable-panels";
export { Separator } from "./components/separator.tsx";
export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "./components/sheet.tsx";
export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./components/tooltip.tsx";
export { Progress } from "./components/progress.tsx";
export { Avatar, AvatarBadge, AvatarFallback } from "./components/avatar.tsx";
export { HoverCard, HoverCardContent, HoverCardTrigger } from "./components/hover-card.tsx";
export { Toggle } from "./components/toggle.tsx";
export { ToggleGroup, ToggleGroupItem } from "./components/toggle-group.tsx";
export { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/tabs.tsx";
export { Spinner } from "./components/spinner.tsx";
export { Textarea } from "./components/textarea.tsx";
export { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./components/collapsible.tsx";
export {
  ContextMenu,
  ContextMenuContent,
  ContextMenuCheckboxItem,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./components/context-menu.tsx";
export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./components/dropdown-menu.tsx";
export {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea,
} from "./components/input-group.tsx";
export {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemHeader,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "./components/item.tsx";
export {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
  MessageGroup,
  MessageHeader,
} from "./components/message.tsx";
export { ButtonGroup } from "./components/button-group.tsx";
export { Bubble, BubbleContent, BubbleGroup, BubbleReactions } from "./components/bubble.tsx";
export { Marker, MarkerContent, MarkerIcon } from "./components/marker.tsx";
export {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "./components/trace.tsx";
export {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockFooter,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "./components/code-block.tsx";
export { useHighlightedCode } from "./hooks/use-highlighted-code.ts";
export { languageOf } from "./lib/highlighter.tsx";
export {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireDescription,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSkip,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "./components/questionnaire.tsx";
export {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldTitle,
} from "./components/field.tsx";
export {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "./components/native-select.tsx";
export {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "./components/command.tsx";
export {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "./components/popover.tsx";
export {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "./components/table.tsx";
export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "./components/select.tsx";
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./components/dialog.tsx";
export { Kbd, KbdGroup } from "./components/kbd.tsx";
export {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "./components/breadcrumb.tsx";
// `ConditionChoice` and `ConditionIconButton` are for condition editors only.
export {
  Choice as ConditionChoice,
  ConditionRow,
  fresh,
  Gone,
  Tiny as ConditionIconButton,
  type Names as ConditionNames,
} from "./custom/ConditionRow.tsx";
export { FileTreeFile, FileTreeFolder, FileTreeList, FileTreeSplit } from "./custom/FileTree.tsx";
export { DiffView } from "./custom/DiffView.tsx";
export {
  CodeExcerpt,
  CodeExcerptBar,
  PatchView,
  parsePatch,
  splitRows,
  type Below,
  type PatchLine,
} from "./custom/PatchView.tsx";
export {
  Markdown,
  MarkdownViewer,
  type MarkdownMedia,
  type MarkdownMode,
} from "./custom/Markdown.tsx";
export {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "./components/chart.tsx";
// The recharts parts charts are drawn with: features import them from here, never from
// recharts itself (lint: dev-hub/ui-from-core), so core holds the one chart library.
export {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  Scatter,
  XAxis,
  YAxis,
} from "recharts";
export { Shortcut } from "./custom/Shortcut.tsx";
export { ProgressRing } from "./custom/ProgressRing.tsx";
export { ActionsMenu, RowMenus, type RowAction } from "./custom/RowMenus.tsx";
export { SidebarButton } from "./custom/SidebarButton.tsx";
export { MentionChip, type MentionFact } from "./custom/MentionChip.tsx";
export {
  AttachButton,
  AttachedDrafts,
  AttachmentChip,
  ContextBudgetAsk,
  ContextChips,
  ContextResults,
  formatTokens,
  SentContext,
  useContextPick,
  type ContextPick,
} from "./custom/ContextPicker.tsx";
