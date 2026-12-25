/**
 * Design-system gallery (@veltab/console): living tokens plus
 * every @veltab/ui shadcn component. Swatches and contrast chips
 * read computed --vt-* values at runtime, so the page re-proves
 * the system (WCAG ratios included) in both themes instead of
 * asserting it. Theme is host-controlled when props are passed;
 * otherwise the gallery toggles the .dark class on <html> itself.
 */
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@veltab/ui/components/ui/alert-dialog";
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "@veltab/ui/components/ui/avatar";
import { Badge } from "@veltab/ui/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@veltab/ui/components/ui/breadcrumb";
import { Button } from "@veltab/ui/components/ui/button";
import { Calendar } from "@veltab/ui/components/ui/calendar";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@veltab/ui/components/ui/card";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@veltab/ui/components/ui/chart";
import { Checkbox } from "@veltab/ui/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@veltab/ui/components/ui/collapsible";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@veltab/ui/components/ui/command";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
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
} from "@veltab/ui/components/ui/context-menu";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@veltab/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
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
} from "@veltab/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@veltab/ui/components/ui/empty";
import {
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
} from "@veltab/ui/components/ui/field";
import { Input } from "@veltab/ui/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea,
} from "@veltab/ui/components/ui/input-group";
import { Kbd, KbdGroup } from "@veltab/ui/components/ui/kbd";
import { Label } from "@veltab/ui/components/ui/label";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@veltab/ui/components/ui/pagination";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@veltab/ui/components/ui/popover";
import { Progress } from "@veltab/ui/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@veltab/ui/components/ui/radio-group";
import { ScrollArea } from "@veltab/ui/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import { Separator } from "@veltab/ui/components/ui/separator";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@veltab/ui/components/ui/sheet";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
} from "@veltab/ui/components/ui/sidebar";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import { Slider } from "@veltab/ui/components/ui/slider";
import { Toaster } from "@veltab/ui/components/ui/sonner";
import { Switch } from "@veltab/ui/components/ui/switch";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@veltab/ui/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@veltab/ui/components/ui/tabs";
import { Textarea } from "@veltab/ui/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@veltab/ui/components/ui/tooltip";
import {
  Check,
  ChevronsUpDown,
  Globe,
  Loader2,
  Monitor,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  Trash2,
} from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Area, AreaChart, CartesianGrid, XAxis } from "recharts";
import { toast } from "sonner";
import { messages, type Locale } from "./i18n/index";
import { PageHeader } from "./page-header";

/* ----------------------------------------------------------------
 * Runtime token evidence. Swatches never hardcode a color value:
 * they read the computed --vt-* variables, so values and contrast
 * chips track the active theme live.
 * -------------------------------------------------------------- */

const TOKEN_NAMES = [
  "--vt-bg-canvas",
  "--vt-bg-surface",
  "--vt-bg-elevated",
  "--vt-bg-sidebar",
  "--vt-bg-veil",
  "--muted",
  "--secondary",
  "--accent",
  "--vt-text-primary",
  "--vt-text-secondary",
  "--vt-text-muted",
  "--vt-brand-indigo",
  "--vt-brand-indigo-hover",
  "--vt-brand-cyan",
  "--vt-link",
  "--primary-foreground",
  "--brand",
  "--brand-foreground",
  "--brand-muted",
  "--telemetry",
  "--success",
  "--warning",
  "--info",
  "--destructive",
  "--destructive-muted",
  "--destructive-muted-foreground",
  "--success-muted-foreground",
  "--warning-muted-foreground",
  "--info-muted-foreground",
  "--vt-border-subtle",
  "--vt-border-default",
  "--vt-border-focus",
  "--vt-status-running",
  "--vt-status-running-bg",
  "--vt-status-warn",
  "--vt-status-warn-bg",
  "--vt-status-error",
  "--vt-status-error-bg",
  "--vt-status-idle",
  "--vt-status-idle-bg",
] as const;

function useTokenValues(theme: string) {
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const cs = getComputedStyle(document.documentElement);
      const out: Record<string, string> = {};
      for (const name of TOKEN_NAMES) out[name] = cs.getPropertyValue(name).trim();
      setValues(out);
    });
    return () => cancelAnimationFrame(raf);
  }, [theme]);
  return values;
}

function parseColor(value: string): [number, number, number] | null {
  const v = value.trim();
  if (v.startsWith("#")) {
    const hex = v.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      return [r, g, b];
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return [r, g, b];
    }
    return null;
  }
  const m = v.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return null;
}

function luminance([r, g, b]: [number, number, number]) {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fg: string, bg: string): number | null {
  const a = parseColor(fg);
  const b = parseColor(bg);
  if (!a || !b) return null;
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** AA chip for a text token against a surface token, both read live. */
function ContrastChip({
  fgVar,
  bgVar,
  values,
  surface,
}: {
  fgVar: string;
  bgVar: string;
  values: Record<string, string>;
  surface: string;
}) {
  const ratio = contrastRatio(values[fgVar] ?? "", values[bgVar] ?? "");
  if (ratio === null) return null;
  const band = ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : "FAIL";
  return (
    <span
      className="inline-flex items-baseline gap-1.5 font-mono text-xs tabular-nums"
      title={`${fgVar} on ${bgVar}`}
    >
      <span className="text-muted-foreground">{surface}</span>
      <span
        className={
          band === "FAIL"
            ? "font-medium text-[var(--vt-status-error)]"
            : "text-muted-foreground"
        }
      >
        {ratio.toFixed(1)}
      </span>
      <span
        className={
          band === "FAIL"
            ? "font-medium text-[var(--vt-status-error)]"
            : band === "AAA"
              ? "font-medium text-[var(--vt-status-running)]"
              : "text-foreground"
        }
      >
        {band}
      </span>
    </span>
  );
}

/** One token swatch: live color, var name, computed value. */
function Swatch({
  name,
  label,
  values,
  height = "h-12",
  chip,
}: {
  name: string;
  label: string;
  values: Record<string, string>;
  height?: string;
  chip?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <div
        className={`${height} rounded-md border border-border transition-[background-color] duration-200`}
        style={{ background: `var(${name})` }}
        aria-hidden
      />
      <div className="mt-2 space-y-0.5">
        <p className="truncate text-xs font-medium">{label}</p>
        <p className="truncate font-mono text-xs text-muted-foreground">
          {name}
        </p>
                        <p className="break-words font-mono text-xs leading-4 tabular-nums text-muted-foreground">
          {values[name] || "…"}
        </p>
        {chip}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------
 * Layout primitives: typographic sections (not cards — a card
 * inside a card is noise), an anchor nav on large screens, and a
 * bordered demo box per component sample.
 * -------------------------------------------------------------- */

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-24">
      <h2 className="font-mono text-sm">{title}</h2>
      <div className="mt-6 space-y-10">{children}</div>
    </section>
  );
}

function GroupTitle({ children }: { children: ReactNode }) {
  return (
    <h3 className="flex items-baseline gap-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
      {children}
    </h3>
  );
}

function DemoBox({
  title,
  wide = false,
  children,
}: {
  title: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={wide ? "md:col-span-2" : undefined}>
      <div className="overflow-hidden rounded-lg border border-border">
        <div className="border-b border-border px-4 py-2 font-mono text-xs text-muted-foreground">
          {title}
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------
 * Gallery
 * -------------------------------------------------------------- */

export function DesignSystemGallery({
  locale,
  theme: themeProp,
  onThemeChange,
}: {
  locale: Locale;
  theme?: "dark" | "light";
  onThemeChange?: (theme: "dark" | "light") => void;
}) {
  const t = messages(locale);
  const [classTheme, setClassTheme] = useState<"dark" | "light">(() =>
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark")
      ? "dark"
      : "light",
  );
  const theme = themeProp ?? classTheme;
  useEffect(() => {
    if (themeProp) return;
    document.documentElement.classList.remove("dark", "light");
    document.documentElement.classList.add(classTheme);
  }, [classTheme, themeProp]);
  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    if (onThemeChange) onThemeChange(next);
    else setClassTheme(next);
  };
  const [slider, setSlider] = useState([40]);
  const [progress, setProgress] = useState(40);
  const [checked, setChecked] = useState(true);
  const [switched, setSwitched] = useState(true);
  const [radio, setRadio] = useState("a");
  const [date, setDate] = useState<Date | undefined>(() => new Date());
  const [range, setRange] = useState<
    { from: Date | undefined; to?: Date | undefined } | undefined
  >(undefined);

  const values = useTokenValues(theme);

  // Section headings mirror the component names (English mono),
  // with the localized term alongside except in English itself.
  const sec = (en: string, local: string) =>
    locale === "en" ? en : `${en} · ${local}`;

  const nav: { group: string; items: { id: string; label: string }[] }[] = [
    {
      group: t.dsFoundations,
      items: [
        { id: "ds-color", label: t.dsColor },
        { id: "ds-typography", label: t.dsTypography },
        { id: "ds-radius", label: t.dsRadius },
        { id: "ds-motion", label: t.dsMotion },
      ],
    },
    {
      group: t.dsComponents,
      items: [
        { id: "ds-actions", label: "Actions" },
        { id: "ds-inputs", label: "Inputs" },
        { id: "ds-data", label: "Data" },
        { id: "ds-feedback", label: "Feedback" },
        { id: "ds-overlays", label: "Overlays" },
        { id: "ds-layout", label: "Layout" },
      ],
    },
  ];

  const textTiers = [
    { name: "--vt-text-primary", label: "primary" },
    { name: "--vt-text-secondary", label: "secondary" },
    { name: "--vt-text-muted", label: "muted" },
  ];
  const contrastSurfaces = [
    { name: "--vt-bg-canvas", label: "canvas" },
    { name: "--vt-bg-surface", label: "surface" },
    { name: "--vt-bg-elevated", label: "elevated" },
  ];
  const statusChips = [
    {
      label: t.running,
      fg: "--success-muted-foreground",
      bg: "--success-muted",
    },
    {
      label: t.takeover,
      fg: "--warning-muted-foreground",
      bg: "--warning-muted",
    },
    {
      label: t.failed,
      fg: "--destructive-muted-foreground",
      bg: "--destructive-muted",
    },
    { label: t.stopped, fg: "--vt-status-idle", bg: "--vt-status-idle-bg" },
  ];

  const chartData = [
    { month: "Jan", running: 8, stopped: 3 },
    { month: "Feb", running: 11, stopped: 4 },
    { month: "Mar", running: 10, stopped: 2 },
    { month: "Apr", running: 14, stopped: 5 },
    { month: "May", running: 17, stopped: 4 },
    { month: "Jun", running: 21, stopped: 6 },
  ];
  const chartConfig = {
    running: { label: t.running, color: "var(--chart-1)" },
    stopped: { label: t.stopped, color: "var(--chart-2)" },
  } satisfies ChartConfig;

  const typeStyles: { label: string; style: CSSProperties }[] = [
    { label: "caption", style: { fontSize: "0.75rem", lineHeight: "1rem" } },
    { label: "body 14/20", style: { fontSize: "0.875rem", lineHeight: "1.25rem" } },
    { label: "body lg", style: { fontSize: "1rem", lineHeight: "1.5rem" } },
    { label: "title", style: { fontSize: "1.125rem", lineHeight: "1.75rem" } },
    { label: "headline", style: { fontSize: "1.5rem", lineHeight: "2rem" } },
  ];
  const radii = [
    { label: "sm 4", className: "rounded-sm" },
    { label: "md 6 · controls", className: "rounded-md" },
    { label: "lg 8 · menus", className: "rounded-lg" },
    { label: "xl 12 · cards", className: "rounded-xl" },
  ];

  return (
    <TooltipProvider>
      <section>
        <PageHeader
          title={t.designSystem}
          sub={
            <p className="mt-1 text-[13px] text-muted-foreground">
              {t.designSystemHint}
            </p>
          }
        >
          <Button type="button" variant="outline" onClick={toggleTheme}>
            {theme === "dark" ? <Sun /> : <Moon />} {t.theme}
          </Button>
        </PageHeader>

        <div className="lg:grid lg:grid-cols-[152px_minmax(0,1fr)] lg:gap-10">
          <nav
            aria-label={t.designSystem}
            className="hidden shrink-0 lg:sticky lg:top-24 lg:-mt-2 lg:block lg:self-start"
          >
            {nav.map((group) => (
              <div key={group.group} className="mb-6">
                <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {group.group}
                </p>
                <ul className="space-y-1 border-l border-border">
                  {group.items.map((item) => (
                    <li key={item.id}>
                      <a
                        href={`#${item.id}`}
                        className="-ml-px block border-l border-transparent pl-3 text-[13px] text-muted-foreground transition-colors duration-150 hover:border-foreground hover:text-foreground"
                      >
                        {item.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>

          <div className="space-y-14">
            {/* ------------------------- Color ----------------------- */}
            <Section id="ds-color" title={sec("Color", t.dsColor)}>
              <div className="space-y-8">
                <div>
                  <GroupTitle>Surfaces</GroupTitle>
                  <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4 xl:grid-cols-6">
                    <Swatch
                      name="--vt-bg-canvas"
                      label="canvas"
                      values={values}
                    />
                    <Swatch
                      name="--vt-bg-surface"
                      label="surface"
                      values={values}
                    />
                    <Swatch
                      name="--vt-bg-elevated"
                      label="elevated"
                      values={values}
                    />
                    <Swatch
                      name="--vt-bg-sidebar"
                      label="sidebar"
                      values={values}
                    />
                    <Swatch
                      name="--vt-bg-veil"
                      label="veil"
                      values={values}
                    />
                    <Swatch name="--accent" label="accent" values={values} />
                  </div>
                </div>

                <div>
                  <GroupTitle>
                    Text · ≥ 4.5:1 on every surface (WCAG AA)
                  </GroupTitle>
                  <div className="mt-4 space-y-3">
                    {textTiers.map((tier) => (
                      <div
                        key={tier.name}
                        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-lg border border-border px-4 py-3"
                      >
                        <div className="flex min-w-0 flex-wrap items-baseline gap-3">
                          <span
                            className="min-w-0 basis-full text-sm sm:basis-auto"
                            style={{ color: `var(${tier.name})` }}
                          >
                            {t.emptyHint}
                          </span>
                          <span className="shrink-0 font-mono text-xs text-muted-foreground">
                            {tier.label}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5">
                          {contrastSurfaces.map((surface) => (
                            <ContrastChip
                              key={surface.name}
                              fgVar={tier.name}
                              bgVar={surface.name}
                              values={values}
                              surface={surface.label}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <GroupTitle>Brand · AI, links and focus</GroupTitle>
                  <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4">
                    {[
                      { name: "--brand", label: "brand · indigo" },
                      { name: "--telemetry", label: "telemetry · cyan" },
                      { name: "--brand-muted", label: "brand muted" },
                      { name: "--vt-link", label: "link · text indigo" },
                    ].map((entry) => (
                      <Swatch
                        key={entry.name}
                        name={entry.name}
                        label={entry.label}
                        values={values}
                        chip={
                          entry.name === "--vt-link" || entry.name === "--brand-muted" ? (
                            <ContrastChip
                              fgVar={entry.name}
                              bgVar="--vt-bg-elevated"
                              values={values}
                              surface="on elevated"
                            />
                          ) : (
                            <ContrastChip
                              fgVar={entry.name === "--brand" ? "--brand-foreground" : "--primary-foreground"}
                              bgVar={entry.name}
                              values={values}
                              surface="label on it"
                            />
                          )
                        }
                      />
                    ))}
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4">
                    {[
                      { name: "--success", label: "success" },
                      { name: "--warning", label: "warning" },
                      { name: "--info", label: "info" },
                      { name: "--destructive", label: "destructive" },
                    ].map((entry) => (
                      <Swatch
                        key={entry.name}
                        name={entry.name}
                        label={entry.label}
                        values={values}
                        height="h-8"
                      />
                    ))}
                  </div>
                </div>

                <div>
                  <GroupTitle>Status</GroupTitle>
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    {statusChips.map((chip) => (
                      <span
                        key={chip.label}
                        className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-mono text-xs"
                        style={{
                          background: `var(${chip.bg})`,
                          color: `var(${chip.fg})`,
                        }}
                      >
                        {chip.label}
                      </span>
                    ))}
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4">
                    <Swatch
                      name="--vt-status-running"
                      label="running"
                      values={values}
                      height="h-8"
                    />
                    <Swatch
                      name="--vt-status-warn"
                      label="warn"
                      values={values}
                      height="h-8"
                    />
                    <Swatch
                      name="--vt-status-error"
                      label="error"
                      values={values}
                      height="h-8"
                    />
                    <Swatch
                      name="--vt-status-idle"
                      label="idle"
                      values={values}
                      height="h-8"
                    />
                  </div>
                </div>

                <div>
                  <GroupTitle>Borders · hairlines, no heavy shadows</GroupTitle>
                  <div className="mt-4 space-y-3">
                    {[
                      { name: "--vt-border-subtle", label: "subtle" },
                      { name: "--vt-border-default", label: "default" },
                      { name: "--vt-border-focus", label: "focus · ring" },
                    ].map((border) => (
                      <div
                        key={border.name}
                        className="flex items-center gap-4"
                      >
                        <span
                          className="h-8 flex-1 rounded-md border"
                          style={{ borderColor: `var(${border.name})` }}
                          aria-hidden
                        />
                        <span className="w-40 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                          {border.label}
                        </span>
                        <span className="hidden w-28 shrink-0 truncate font-mono text-xs text-muted-foreground sm:block">
                          {values[border.name]}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </Section>

            {/* ---------------------- Typography --------------------- */}
            <Section id="ds-typography" title={sec("Typography", t.dsTypography)}>
              <div className="space-y-8">
                <div>
                  <GroupTitle>Scale · Inter / CJK fallbacks</GroupTitle>
                  <div className="mt-4 space-y-3 rounded-lg border border-border p-4">
                    {typeStyles.map((entry) => (
                      <div
                        key={entry.label}
                        className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1"
                      >
                        <span style={entry.style}>
                          {t.noProfilesDesc}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-muted-foreground">
                          {entry.label}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <GroupTitle>
                    Mono · JetBrains Mono · tabular-nums for data
                  </GroupTitle>
                  <div className="mt-4 rounded-lg border border-border p-4 font-mono text-xs">
                    <div className="grid grid-cols-3 gap-2 tabular-nums text-muted-foreground sm:grid-cols-6">
                      {["", "0.0.1", "0.1.0", "1.0.0", "1.1.0", "118.0"]
                        .slice(1)
                        .map((version) => (
                          <span key={version} className="text-foreground">
                            {version}
                          </span>
                        ))}
                      {["us-shop-01", "eu-uk-02", "jp-03", "de-04", "br-05"].map(
                        (browser) => (
                          <span key={browser} className="truncate">
                            {browser}
                          </span>
                        ),
                      )}
                      {["12%", "34%", "56%", "78%", "100%"].map((progress) => (
                        <span key={progress} className="tabular-nums text-foreground">
                          {progress}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </Section>

            {/* ------------------------- Radius ----------------------- */}
            <Section id="ds-radius" title={sec("Radius", t.dsRadius)}>
              <div className="space-y-8">
                <div>
                  <GroupTitle>Radius scale</GroupTitle>
                  <div className="mt-4 flex flex-wrap gap-6">
                    {radii.map((radius) => (
                      <div key={radius.label} className="text-center">
                        <div
                          className={`size-16 border border-border bg-surface ${radius.className}`}
                          aria-hidden
                        />
                        <p className="mt-2 font-mono text-xs tabular-nums text-muted-foreground">
                          {radius.label}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <GroupTitle>Elevation · border or shadow, never both heavy</GroupTitle>
                  <div className="mt-4 flex flex-wrap gap-6">
                    <div className="w-40">
                      <div
                        className="h-16 rounded-xl border border-border bg-card"
                        style={{ boxShadow: "var(--vt-card-shadow)" }}
                        aria-hidden
                      />
                      <p className="mt-2 font-mono text-xs text-muted-foreground">
                        card-shadow
                      </p>
                    </div>
                    <div className="w-40">
                      <div
                        className="h-16 rounded-xl border border-border bg-card"
                        style={{ boxShadow: "var(--vt-popover-shadow)" }}
                        aria-hidden
                      />
                      <p className="mt-2 font-mono text-xs text-muted-foreground">
                        popover-shadow
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </Section>

            {/* ------------------------- Motion ----------------------- */}
            <Section id="ds-motion" title={sec("Motion", t.dsMotion)}>
              <div className="space-y-8">
                <div>
                  <GroupTitle>
                    Ease · cubic-bezier(0.16, 1, 0.3, 1) · 150 / 220 ms
                  </GroupTitle>
                  <div className="mt-4 flex flex-wrap items-center gap-8 rounded-lg border border-border p-4">
                    <svg
                      width="88"
                      height="88"
                      viewBox="0 0 100 100"
                      fill="none"
                      aria-hidden
                      className="text-muted-foreground"
                    >
                      <rect x="1" y="1" width="98" height="98" rx="6" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2" />
                      <path d="M 12 88 C 28 8 42 8 88 8" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                    </svg>
                    <div
                      className="grid h-10 flex-1 min-w-40 items-center rounded-md border border-border bg-surface px-2 motion-safe:transition-transform motion-safe:duration-200 hover:translate-x-2"
                      style={{ transitionTimingFunction: "var(--vt-ease)" }}
                    >
                      <span className="font-mono text-xs text-muted-foreground">
                        hover → --vt-ease
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </Section>

            {/* ----------------------- Components --------------------- */}
            <Section id="ds-actions" title={sec("Components", t.dsComponents)}>
              <div className="space-y-10">
                <div className="grid items-start gap-4 md:grid-cols-2">
                  <DemoBox title={`Button · ${t.dsVariants}`}>
                    <div className="flex flex-wrap items-center gap-3">
                      <Button>default</Button>
                      <Button variant="outline">outline</Button>
                      <Button variant="secondary">secondary</Button>
                      <Button variant="ghost">ghost</Button>
                      <Button variant="destructive">destructive</Button>
                      <Button variant="link">link</Button>
                    </div>
                  </DemoBox>
                  <DemoBox title={`Button · ${t.dsSizes} / ${t.dsStates}`}>
                    <div className="flex flex-wrap items-center gap-3">
                      <Button size="xs">xs</Button>
                      <Button size="sm">sm</Button>
                      <Button>default</Button>
                      <Button size="lg">lg</Button>
                      <Button size="icon" aria-label="icon">
                        <Plus />
                      </Button>
                      <Button size="icon-sm" aria-label="icon-sm">
                        <Plus />
                      </Button>
                      <Button disabled>{t.dsDisabled}</Button>
                      <Button disabled>
                        <Loader2 className="animate-spin" /> {t.loading}
                      </Button>
                    </div>
                  </DemoBox>
                  <DemoBox title="Badge">
                    <div className="flex flex-wrap items-center gap-3">
                      <Badge>default</Badge>
                      <Badge variant="secondary">secondary</Badge>
                      <Badge variant="outline">outline</Badge>
                      <Badge variant="destructive">destructive</Badge>
                      <Badge variant="ghost">ghost</Badge>
                      <Badge variant="link">link</Badge>
                    </div>
                  </DemoBox>
                  <DemoBox title="Avatar">
                    <div className="flex flex-wrap items-center gap-3">
                      <Avatar>
                        <AvatarFallback>VT</AvatarFallback>
                        <AvatarBadge />
                      </Avatar>
                      <AvatarGroup>
                        <Avatar>
                          <AvatarFallback>A</AvatarFallback>
                        </Avatar>
                        <Avatar>
                          <AvatarFallback>B</AvatarFallback>
                        </Avatar>
                        <AvatarGroupCount>+3</AvatarGroupCount>
                      </AvatarGroup>
                    </div>
                  </DemoBox>
                </div>
              </div>
            </Section>

            <Section id="ds-inputs" title={sec("Components · Inputs", `${t.dsComponents} · Inputs`)}>
              <div className="space-y-10">
                <div className="grid items-start gap-4 md:grid-cols-2">
                  <DemoBox title="Input / Textarea / Label">
                    <div className="grid w-full gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="ds-input">{t.name}</Label>
                        <Input id="ds-input" placeholder="us-shop-01" />
                      </div>
                      <Input disabled placeholder={t.dsDisabled} />
                      <Input aria-invalid placeholder="aria-invalid" />
                      <Textarea placeholder={t.tagsHint} />
                      <Textarea disabled placeholder={t.dsDisabled} />
                    </div>
                  </DemoBox>
                  <DemoBox title="InputGroup">
                    <div className="grid w-full gap-3">
                      <InputGroup>
                        <InputGroupAddon>
                          <Search />
                        </InputGroupAddon>
                        <InputGroupInput placeholder={t.searchPlaceholder} />
                        <InputGroupAddon align="inline-end">
                          <Kbd>⌘K</Kbd>
                        </InputGroupAddon>
                      </InputGroup>
                      <InputGroup>
                        <InputGroupAddon>
                          <InputGroupText>https://</InputGroupText>
                        </InputGroupAddon>
                        <InputGroupInput placeholder="example.com" />
                        <InputGroupAddon align="inline-end">
                          <InputGroupButton>{t.copy}</InputGroupButton>
                        </InputGroupAddon>
                      </InputGroup>
                      <InputGroup>
                        <InputGroupTextarea placeholder={t.tagsHint} />
                        <InputGroupAddon align="block-end">
                          <InputGroupButton size="sm">{t.save}</InputGroupButton>
                        </InputGroupAddon>
                      </InputGroup>
                    </div>
                  </DemoBox>
                  <DemoBox title="Checkbox / Switch / RadioGroup">
                    <div className="flex flex-col gap-3">
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(v) => setChecked(v === true)}
                        />
                        {t.startImmediately}
                      </label>
                      <Checkbox disabled aria-label={t.dsDisabled} />
                      <label className="flex items-center gap-2 text-sm">
                        <Switch checked={switched} onCheckedChange={setSwitched} />
                        {t.theme}
                      </label>
                      <Switch disabled aria-label={t.dsDisabled} />
                      <RadioGroup value={radio} onValueChange={setRadio}>
                        {["a", "b"].map((value) => (
                          <label key={value} className="flex items-center gap-2 text-sm">
                            <RadioGroupItem value={value} /> {value}
                          </label>
                        ))}
                        <label className="flex items-center gap-2 text-sm">
                          <RadioGroupItem value="c" disabled /> {t.dsDisabled}
                        </label>
                      </RadioGroup>
                    </div>
                  </DemoBox>
                  <DemoBox title="Select">
                    <div className="flex flex-wrap gap-3">
                      <Select defaultValue="windows">
                        <SelectTrigger className="w-44">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectLabel>{t.platformLabel}</SelectLabel>
                            <SelectItem value="windows">Windows</SelectItem>
                            <SelectItem value="macos">macOS</SelectItem>
                            <SelectItem value="linux">Linux</SelectItem>
                          </SelectGroup>
                          <SelectSeparator />
                          <SelectItem value="disabled" disabled>
                            {t.dsDisabled}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                      <Select disabled>
                        <SelectTrigger className="w-44">
                          <SelectValue placeholder={t.dsDisabled} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="x">x</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </DemoBox>
                  <DemoBox title="Field" wide>
                    <FieldSet>
                      <FieldLegend>{t.browserSettings}</FieldLegend>
                      <FieldGroup>
                        <Field>
                          <FieldLabel htmlFor="ds-field-name">{t.name}</FieldLabel>
                          <Input id="ds-field-name" placeholder="us-shop-01" />
                          <FieldDescription>{t.tagsHint}</FieldDescription>
                        </Field>
                        <Field data-invalid>
                          <FieldLabel htmlFor="ds-field-invalid">{t.name}</FieldLabel>
                          <Input id="ds-field-invalid" aria-invalid />
                          <FieldError>{t.nameRequired}</FieldError>
                        </Field>
                        <FieldSeparator />
                        <Field orientation="horizontal">
                          <FieldContent>
                            <FieldTitle>{t.startImmediately}</FieldTitle>
                            <FieldDescription>{t.emptyHint}</FieldDescription>
                          </FieldContent>
                          <Switch defaultChecked />
                        </Field>
                      </FieldGroup>
                    </FieldSet>
                  </DemoBox>
                  <DemoBox title="Slider / Progress">
                    <div className="grid w-full gap-4">
                      <Slider
                        value={slider}
                        onValueChange={setSlider}
                        max={100}
                        step={1}
                      />
                      <Slider defaultValue={[20]} disabled />
                      <div className="flex items-center gap-3">
                        <Progress value={progress} className="flex-1" />
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setProgress((v) => (v + 20) % 120)}
                        >
                          {progress}%
                        </Button>
                      </div>
                    </div>
                  </DemoBox>
                  <DemoBox title="Calendar" wide>
                    <div className="flex flex-wrap items-start gap-6">
                      <Calendar
                        mode="single"
                        selected={date}
                        onSelect={setDate}
                        className="rounded-lg border border-border"
                      />
                      <Calendar
                        mode="range"
                        selected={range}
                        onSelect={setRange}
                        className="rounded-lg border border-border"
                      />
                      <p className="font-mono text-xs text-muted-foreground">
                        {date ? date.toISOString().slice(0, 10) : "—"}
                        {" · "}
                        {range?.from
                          ? range.from.toISOString().slice(0, 10)
                          : "—"}
                        {" → "}
                        {range?.to ? range.to.toISOString().slice(0, 10) : "—"}
                      </p>
                    </div>
                  </DemoBox>
                </div>
              </div>
            </Section>

            <Section id="ds-data" title={sec("Components · Data", `${t.dsComponents} · Data`)}>
              <div className="space-y-10">
                <div className="grid items-start gap-4 md:grid-cols-2">
                  <DemoBox title="Table" wide>
                    <Table>
                      <TableCaption>{t.browsers}</TableCaption>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t.name}</TableHead>
                          <TableHead>{t.statusInfo}</TableHead>
                          <TableHead className="text-right">{t.action}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        <TableRow>
                          <TableCell className="font-mono">us-shop-01</TableCell>
                          <TableCell>{t.running}</TableCell>
                          <TableCell className="text-right">{t.watch}</TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell className="font-mono">eu-shop-02</TableCell>
                          <TableCell>{t.stopped}</TableCell>
                          <TableCell className="text-right">{t.start}</TableCell>
                        </TableRow>
                      </TableBody>
                      <TableFooter>
                        <TableRow>
                          <TableCell colSpan={3}>2</TableCell>
                        </TableRow>
                      </TableFooter>
                    </Table>
                  </DemoBox>
                  <DemoBox title="Breadcrumb / Kbd / Separator">
                    <div className="flex flex-col gap-4">
                      <Breadcrumb>
                        <BreadcrumbList>
                          <BreadcrumbItem>
                            <BreadcrumbLink href="#">{t.browsers}</BreadcrumbLink>
                          </BreadcrumbItem>
                          <BreadcrumbSeparator />
                          <BreadcrumbItem>
                            <BreadcrumbEllipsis />
                          </BreadcrumbItem>
                          <BreadcrumbSeparator />
                          <BreadcrumbItem>
                            <BreadcrumbPage>us-shop-01</BreadcrumbPage>
                          </BreadcrumbItem>
                        </BreadcrumbList>
                      </Breadcrumb>
                      <KbdGroup>
                        <Kbd>⌘</Kbd>
                        <Kbd>K</Kbd>
                      </KbdGroup>
                      <Separator />
                      <div className="flex items-center gap-3">
                        <span className="text-sm">A</span>
                        <Separator orientation="vertical" className="h-6" />
                        <span className="text-sm">B</span>
                      </div>
                    </div>
                  </DemoBox>
                  <DemoBox title="Pagination">
                    <Pagination>
                      <PaginationContent>
                        <PaginationItem>
                          <PaginationPrevious href="#" />
                        </PaginationItem>
                        <PaginationItem>
                          <PaginationLink href="#" isActive>
                            1
                          </PaginationLink>
                        </PaginationItem>
                        <PaginationItem>
                          <PaginationLink href="#">2</PaginationLink>
                        </PaginationItem>
                        <PaginationItem>
                          <PaginationEllipsis />
                        </PaginationItem>
                        <PaginationItem>
                          <PaginationNext href="#" />
                        </PaginationItem>
                      </PaginationContent>
                    </Pagination>
                  </DemoBox>
                  <DemoBox title="ScrollArea">
                    <ScrollArea className="h-28 rounded-lg border border-border p-3">
                      <div className="space-y-2 font-mono text-xs">
                        {Array.from({ length: 12 }, (_, i) => (
                          <p key={i}>
                            browser-{String(i + 1).padStart(2, "0")} ·{" "}
                            {i % 2 ? t.running : t.stopped}
                          </p>
                        ))}
                      </div>
                    </ScrollArea>
                  </DemoBox>
                  <DemoBox title="Chart" wide>
                    <ChartContainer config={chartConfig} className="h-64 w-full">
                      <AreaChart data={chartData}>
                        <CartesianGrid vertical={false} />
                        <XAxis
                          dataKey="month"
                          tickLine={false}
                          axisLine={false}
                          tickMargin={8}
                        />
                        <ChartTooltip content={<ChartTooltipContent />} />
                        <ChartLegend content={<ChartLegendContent />} />
                        <Area
                          dataKey="running"
                          type="monotone"
                          stroke="var(--color-running)"
                          fill="var(--color-running)"
                          fillOpacity={0.25}
                          isAnimationActive={false}
                        />
                        <Area
                          dataKey="stopped"
                          type="monotone"
                          stroke="var(--color-stopped)"
                          fill="var(--color-stopped)"
                          fillOpacity={0.25}
                          isAnimationActive={false}
                        />
                      </AreaChart>
                    </ChartContainer>
                  </DemoBox>
                </div>
              </div>
            </Section>

            <Section id="ds-feedback" title={sec("Components · Feedback", `${t.dsComponents} · Feedback`)}>
              <div className="space-y-10">
                <div className="grid items-start gap-4 md:grid-cols-2">
                  <DemoBox title="Sonner">
                    <div className="flex flex-wrap gap-3">
                      <Button
                        variant="outline"
                        onClick={() => toast.success(t.saved)}
                      >
                        success
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => toast.error(t.actionFailed)}
                      >
                        error
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => toast.info(t.controlAcquired)}
                      >
                        info
                      </Button>
                      <Toaster theme={theme} position="top-right" />
                    </div>
                  </DemoBox>
                  <DemoBox title="Skeleton">
                    <div className="flex items-center gap-3">
                      <Skeleton className="size-10 rounded-full" />
                      <div className="flex-1 space-y-2">
                        <Skeleton className="h-4 w-2/3" />
                        <Skeleton className="h-4 w-1/3" />
                      </div>
                    </div>
                  </DemoBox>
                  <DemoBox title="Empty" wide>
                    <Empty className="border border-border">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <Monitor />
                        </EmptyMedia>
                        <EmptyTitle>{t.noProfilesTitle}</EmptyTitle>
                        <EmptyDescription>{t.noProfilesDesc}</EmptyDescription>
                      </EmptyHeader>
                      <EmptyContent>
                        <Button>
                          <Plus /> {t.newBrowser}
                        </Button>
                      </EmptyContent>
                    </Empty>
                  </DemoBox>
                </div>
              </div>
            </Section>

            <Section id="ds-overlays" title={sec("Components · Overlays", `${t.dsComponents} · Overlays`)}>
              <div className="space-y-10">
                <div className="grid items-start gap-4 md:grid-cols-2">
                  <DemoBox title="Dialog / AlertDialog / Sheet / Popover">
                    <div className="flex flex-wrap gap-3">
                      <Dialog>
                        <DialogTrigger asChild>
                          <Button variant="outline">Dialog</Button>
                        </DialogTrigger>
                        <DialogContent>
                          <DialogHeader>
                            <DialogTitle>{t.newBrowser}</DialogTitle>
                            <DialogDescription>{t.emptyHint}</DialogDescription>
                          </DialogHeader>
                          <Input placeholder="us-shop-01" />
                          <DialogFooter>
                            <DialogClose asChild>
                              <Button variant="ghost">{t.cancel}</Button>
                            </DialogClose>
                            <Button>{t.create}</Button>
                          </DialogFooter>
                        </DialogContent>
                      </Dialog>
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button variant="destructive">AlertDialog</Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>
                              {t.confirmDeleteProfile("us-shop-01")}
                            </AlertDialogTitle>
                            <AlertDialogDescription>
                              {t.deleteProfileBody}
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
                            <AlertDialogAction>{t.delete}</AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                      <Sheet>
                        <SheetTrigger asChild>
                          <Button variant="outline">Sheet</Button>
                        </SheetTrigger>
                        <SheetContent>
                          <SheetHeader>
                            <SheetTitle>{t.browserSettings}</SheetTitle>
                            <SheetDescription>{t.stopFirstHint}</SheetDescription>
                          </SheetHeader>
                          <div className="px-4">
                            <Input placeholder="us-shop-01" />
                          </div>
                          <SheetFooter>
                            <SheetClose asChild>
                              <Button>{t.save}</Button>
                            </SheetClose>
                          </SheetFooter>
                        </SheetContent>
                      </Sheet>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button variant="outline">Popover</Button>
                        </PopoverTrigger>
                        <PopoverContent>
                          <PopoverHeader>
                            <PopoverTitle>{t.connection}</PopoverTitle>
                            <PopoverDescription>{t.mcpHint}</PopoverDescription>
                          </PopoverHeader>
                        </PopoverContent>
                      </Popover>
                    </div>
                  </DemoBox>
                  <DemoBox title="DropdownMenu / ContextMenu / Tooltip">
                    <div className="flex flex-wrap gap-3">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline">DropdownMenu</Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuLabel>{t.more}</DropdownMenuLabel>
                          <DropdownMenuItem>
                            {t.clone}
                            <DropdownMenuShortcut>⌘D</DropdownMenuShortcut>
                          </DropdownMenuItem>
                          <DropdownMenuCheckboxItem checked>
                            {t.running}
                          </DropdownMenuCheckboxItem>
                          <DropdownMenuRadioGroup value="a">
                            <DropdownMenuRadioItem value="a">A</DropdownMenuRadioItem>
                          </DropdownMenuRadioGroup>
                          <DropdownMenuSub>
                            <DropdownMenuSubTrigger>
                              {t.switchLanguageLabel}
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent>
                              <DropdownMenuItem>English</DropdownMenuItem>
                              <DropdownMenuItem>简体中文</DropdownMenuItem>
                            </DropdownMenuSubContent>
                          </DropdownMenuSub>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive">
                            <Trash2 /> {t.delete}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <ContextMenu>
                        <ContextMenuTrigger className="flex h-16 w-44 items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">
                          ContextMenu
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                          <ContextMenuLabel>{t.more}</ContextMenuLabel>
                          <ContextMenuItem>
                            {t.watch}
                            <ContextMenuShortcut>⌘W</ContextMenuShortcut>
                          </ContextMenuItem>
                          <ContextMenuCheckboxItem checked>
                            {t.running}
                          </ContextMenuCheckboxItem>
                          <ContextMenuRadioGroup value="a">
                            <ContextMenuRadioItem value="a">A</ContextMenuRadioItem>
                          </ContextMenuRadioGroup>
                          <ContextMenuSub>
                            <ContextMenuSubTrigger>{t.snapshots}</ContextMenuSubTrigger>
                            <ContextMenuSubContent>
                              <ContextMenuItem>{t.newSnapshot}</ContextMenuItem>
                            </ContextMenuSubContent>
                          </ContextMenuSub>
                          <ContextMenuSeparator />
                          <ContextMenuItem variant="destructive">
                            {t.delete}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button variant="outline">Tooltip</Button>
                        </TooltipTrigger>
                        <TooltipContent>{t.watch}</TooltipContent>
                      </Tooltip>
                    </div>
                  </DemoBox>
                  <DemoBox title="Command" wide>
                    <Command className="rounded-lg border border-border">
                      <CommandInput placeholder={t.commandPlaceholder} />
                      <CommandList>
                        <CommandEmpty>{t.noMatch}</CommandEmpty>
                        <CommandGroup heading={t.commandPages}>
                          <CommandItem>
                            <Globe /> {t.browsers}
                            <CommandShortcut>⌘1</CommandShortcut>
                          </CommandItem>
                          <CommandItem>
                            <Plus /> {t.newBrowser}
                          </CommandItem>
                        </CommandGroup>
                        <CommandSeparator />
                        <CommandGroup heading={t.commandBrowsers}>
                          <CommandItem>
                            <Monitor /> <span className="font-mono">us-shop-01</span>
                            <Check className="ml-auto" />
                          </CommandItem>
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </DemoBox>
                </div>
              </div>
            </Section>

            <Section id="ds-layout" title={sec("Components · Layout", `${t.dsComponents} · Layout`)}>
              <div className="grid items-start gap-4 md:grid-cols-2">
                <DemoBox title="Card">
                  <Card className="w-full">
                    <CardHeader>
                      <CardTitle>us-shop-01</CardTitle>
                      <CardDescription>
                        {t.timezone} · {t.language}
                      </CardDescription>
                      <CardAction>
                        <Button size="sm" variant="outline">
                          {t.watch}
                        </Button>
                      </CardAction>
                    </CardHeader>
                    <CardContent className="font-mono text-xs text-muted-foreground">
                      socks5://host:1080 · America/New_York · en-US
                    </CardContent>
                    <CardFooter className="gap-2">
                      <Button size="sm">{t.takeover}</Button>
                      <Button size="sm" variant="destructive">
                        {t.stop}
                      </Button>
                    </CardFooter>
                  </Card>
                </DemoBox>
                <DemoBox title="Tabs">
                  <div className="grid gap-4">
                    <Tabs defaultValue="one" className="w-full">
                      <TabsList>
                        <TabsTrigger value="one">{t.browsers}</TabsTrigger>
                        <TabsTrigger value="two">{t.snapshots}</TabsTrigger>
                        <TabsTrigger value="three" disabled>
                          {t.dsDisabled}
                        </TabsTrigger>
                      </TabsList>
                      <TabsContent value="one" className="pt-3 text-sm">
                        {t.browsers}
                      </TabsContent>
                      <TabsContent value="two" className="pt-3 text-sm">
                        {t.snapshots}
                      </TabsContent>
                    </Tabs>
                    <Tabs defaultValue="one">
                      <TabsList variant="line">
                        <TabsTrigger value="one">{t.all}</TabsTrigger>
                        <TabsTrigger value="two">{t.running}</TabsTrigger>
                      </TabsList>
                    </Tabs>
                  </div>
                </DemoBox>
                <DemoBox title="Collapsible">
                  <Collapsible defaultOpen className="w-full">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">us-shop-01</span>
                      <CollapsibleTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t.menu}
                        >
                          <ChevronsUpDown />
                        </Button>
                      </CollapsibleTrigger>
                    </div>
                    <CollapsibleContent className="pt-2 font-mono text-xs text-muted-foreground">
                      socks5://host:1080 · America/New_York · en-US
                    </CollapsibleContent>
                  </Collapsible>
                </DemoBox>
                <DemoBox title="Sidebar" wide>
                  <SidebarProvider className="min-h-0 w-full overflow-hidden rounded-xl border border-border">
                    <Sidebar collapsible="none" className="h-72 w-52 shrink-0">
                      <SidebarHeader>
                        <SidebarInput placeholder={t.searchPlaceholder} />
                      </SidebarHeader>
                      <SidebarContent>
                        <SidebarGroup>
                          <SidebarGroupLabel>{t.browsers}</SidebarGroupLabel>
                          <SidebarGroupContent>
                            <SidebarMenu>
                              <SidebarMenuItem>
                                <SidebarMenuButton isActive>
                                  <Globe /> <span>{t.browsers}</span>
                                </SidebarMenuButton>
                                <SidebarMenuBadge>3</SidebarMenuBadge>
                                <SidebarMenuSub>
                                  <SidebarMenuSubItem>
                                    <SidebarMenuSubButton href="#">
                                      us-shop-01
                                    </SidebarMenuSubButton>
                                  </SidebarMenuSubItem>
                                </SidebarMenuSub>
                              </SidebarMenuItem>
                              <SidebarMenuItem>
                                <SidebarMenuButton>
                                  <Settings /> <span>{t.browserSettings}</span>
                                </SidebarMenuButton>
                              </SidebarMenuItem>
                              <SidebarMenuSkeleton />
                            </SidebarMenu>
                          </SidebarGroupContent>
                        </SidebarGroup>
                      </SidebarContent>
                      <SidebarSeparator />
                      <SidebarFooter>
                        <SidebarMenuButton>
                          <Avatar className="size-6">
                            <AvatarFallback className="text-xs">VT</AvatarFallback>
                          </Avatar>
                          <span>Veltab</span>
                        </SidebarMenuButton>
                      </SidebarFooter>
                      <SidebarRail />
                    </Sidebar>
                    <SidebarInset className="min-w-0 p-4">
                      <SidebarTrigger aria-label={t.menu} />
                      <p className="mt-3 text-sm text-muted-foreground">
                        {t.designSystemHint}
                      </p>
                    </SidebarInset>
                  </SidebarProvider>
                </DemoBox>
              </div>
            </Section>
          </div>
        </div>
      </section>
    </TooltipProvider>
  );
}
