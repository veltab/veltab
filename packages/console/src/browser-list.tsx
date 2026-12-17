import { Button } from "@veltab/ui/components/ui/button";
import { Checkbox } from "@veltab/ui/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@veltab/ui/components/ui/dropdown-menu";
import { Input } from "@veltab/ui/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@veltab/ui/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@veltab/ui/components/ui/popover";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@veltab/ui/components/ui/tooltip";
import { cn } from "@veltab/ui/lib/utils";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Camera,
  Check,
  Copy,
  Eye,
  Hand,
  House,
  LayoutGrid,
  List as ListIcon,
  Loader2,
  Maximize,
  MoreVertical,
  Pencil,
  Pin,
  Play,
  Plus,
  Search,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  BrowserAdapter,
  BrowserController,
  BrowserProfile,
  BrowserState,
  UsageSummary,
} from "./adapter";
import { apiErrorText, errorReason } from "./api-error";
import {
  browserMeta,
  engineLabel,
  ErrorRetry,
  FALLBACK_POLL_INTERVAL_MS,
  setLiveIntent,
  StatusPill,
  statusLabel,
  useAccountEvents,
  useVisiblePolling,
} from "./browser-shared";
import { CloneBrowserDialog } from "./clone-browser-dialog";
import { ConfirmDialog } from "./confirm-dialog";
import { CreateBrowserDialog } from "./create-browser-dialog";
import { messages, type Locale, type Messages } from "./i18n/index";
import { PageHeader } from "./page-header";
import { isValidProxy } from "./proxy-uri";
import { SnapshotsDialog } from "./snapshots-dialog";
import type { ToastFn } from "./toast";
import { useUpgradeGate } from "./upgrade-gate";

export type Filter = "all" | "running" | "ai" | "human" | "failed" | "stopped";
type PendingState = "starting" | "stopping";
type ListView = "card" | "list";

export const THUMB_MIN_INTERVAL_MS = 60_000;
const LIST_VIEW_STORAGE_KEY = "veltab.browserList.view";

function readViewPreference(): ListView {
  if (typeof window === "undefined") return "card";
  try {
    const value = window.localStorage.getItem(LIST_VIEW_STORAGE_KEY);
    if (value === "card" || value === "list") return value;
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  return "card";
}

function sameProfile(a: BrowserProfile, b: BrowserProfile): boolean {
  const aRec = a as unknown as Record<string, unknown>;
  const bRec = b as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(aRec), ...Object.keys(bRec)]);
  for (const key of keys) {
    if (key === "tags") {
      if (
        a.tags.length !== b.tags.length ||
        a.tags.some((tag, i) => tag !== b.tags[i])
      )
        return false;
    } else if (key === "lease") {
      const al = a.lease ?? null;
      const bl = b.lease ?? null;
      if ((al === null) !== (bl === null)) return false;
      if (al && bl) {
        if (
          al.holder !== bl.holder ||
          (al.expiresAt ?? null) !== (bl.expiresAt ?? null) ||
          al.holderType !== bl.holderType ||
          al.heldBySelf !== bl.heldBySelf
        )
          return false;
      }
    } else if (key === "connection") {
      const ac = a.connection ?? null;
      const bc = b.connection ?? null;
      if ((ac === null) !== (bc === null)) return false;
      if (
        ac &&
        bc &&
        (ac.cdpEndpoint !== bc.cdpEndpoint ||
          ac.mcpEndpoint !== bc.mcpEndpoint)
      )
        return false;
    } else if (aRec[key] !== bRec[key]) {
      return false;
    }
  }
  return true;
}

export function mergeProfiles(
  prev: BrowserProfile[],
  next: BrowserProfile[],
): BrowserProfile[] {
  const byId = new Map(prev.map((p) => [p.id, p]));
  let same = prev.length === next.length;
  const merged = next.map((profile, i) => {
    const old = byId.get(profile.id);
    const chosen = old && sameProfile(old, profile) ? old : profile;
    if (chosen !== prev[i]) same = false;
    return chosen;
  });
  return same ? prev : merged;
}

export function sortProfiles(profiles: BrowserProfile[]): BrowserProfile[] {
  return profiles
    .map((profile, index) => {
      const parsed = profile.createdAt ? Date.parse(profile.createdAt) : NaN;
      return {
        profile,
        index,
        pinned: Boolean(profile.pinned),
        time: Number.isNaN(parsed) ? null : parsed,
      };
    })
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.time == null && b.time == null) return a.index - b.index;
      if (a.time == null) return 1;
      if (b.time == null) return -1;
      if (a.time !== b.time) return a.time - b.time;
      return a.index - b.index;
    })
    .map((entry) => entry.profile);
}

/**
 * Return the profile with its effective controller filled in.
 * Module-level on purpose: the list's render path derives `shown`
 * from it inline, so it must not be a component-body const declared
 * after that derivation (a TDZ ReferenceError crashed the list for
 * every account with profiles in pkg-v0.37.0).
 */
export function profilePill(
  p: BrowserProfile,
  controller: BrowserController,
): BrowserProfile {
  return controller === p.controller ? p : { ...p, controller };
}

export function profileMatchesFilter(
  p: BrowserProfile,
  filter: Filter,
): boolean {
  if (filter === "all") return true;
  if (filter === "running") return p.state === "running";
  if (filter === "ai")
    return p.state === "running" && p.controller === "automation";
  if (filter === "human")
    return p.state === "running" && p.controller === "human";
  if (filter === "failed")
    return p.state === "failed" || p.state === "unknown";
  return p.state === "stopped";
}

function formatRuntime(t: Messages, seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return t.secondsShort(s);
  const m = Math.floor(s / 60);
  if (m < 60) return t.minutesShort(m);
  return t.hoursShort((s / 3600).toFixed(1));
}

function ProfileThumb({
  adapter,
  profile: p,
  t,
  pending,
  bumpAt,
  rowError,
  compact = false,
}: {
  adapter: BrowserAdapter;
  profile: BrowserProfile;
  t: Messages;
  pending?: PendingState;
  bumpAt?: number;
  rowError?: string;
  compact?: boolean;
}) {
  const running = p.state === "running";
  const [cycle, setCycle] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [shownSrc, setShownSrc] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastBumpRef = useRef<number | undefined>(undefined);
  const lastFetchRef = useRef(0);

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const request = useCallback(() => {
    lastFetchRef.current = Date.now();
    setAttempt(0);
    setCycle((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!visible || !running) return;
    if (Date.now() - lastFetchRef.current < THUMB_MIN_INTERVAL_MS) return;
    request();
  }, [visible, running, cycle, request]);

  useVisiblePolling(
    () => request(),
    THUMB_MIN_INTERVAL_MS,
    running && visible,
  );

  useEffect(() => {
    if (bumpAt == null) return;
    if (lastBumpRef.current === bumpAt) return;
    lastBumpRef.current = bumpAt;
    if (visible && running) request();
  }, [bumpAt, visible, running, request]);

  const src =
    cycle > 0 && attempt < 2
      ? adapter.screenshotUrl(p.id, cycle * 2 + attempt)
      : null;

  const stopping = pending === "stopping";
  const starting = p.state === "starting" || pending === "starting";
  let message: string | null = null;
  let error = false;
  if (p.state === "failed") {
    message = rowError || t.failed;
    error = true;
  } else if (p.state === "unknown") {
    message = t.stateNodeOffline;
  } else if (stopping) {
    message = t.stopping;
  } else if (starting) {
    message = t.startingLabel;
  } else if (!running) {
    message = t.stopped;
  }

  const showShot = running && !pending && message === null;
  const preload =
    showShot && src && src !== shownSrc ? (
      <img
        src={src}
        alt=""
        aria-hidden
        className="hidden"
        onLoad={() => setShownSrc(src)}
        onError={() => setAttempt((value) => value + 1)}
      />
    ) : null;

  return (
    <div
      ref={rootRef}
      className="relative h-full w-full overflow-hidden bg-muted"
    >
      {showShot && !shownSrc && (
        <span
          className={cn(
            "absolute inset-0 flex items-center justify-center px-2 text-center leading-tight text-muted-foreground",
            compact ? "text-[11px]" : "text-[13px]",
          )}
        >
          {t.running}
        </span>
      )}
      {message && (
        <span
          className={cn(
            "absolute inset-0 flex items-center justify-center px-2 text-center leading-tight",
            compact ? "text-[11px]" : "text-[13px]",
            error ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {message}
        </span>
      )}
      {showShot && shownSrc && (
        <img
          src={shownSrc}
          alt={p.displayName}
          className="absolute inset-0 h-full w-full animate-in object-cover object-top fade-in duration-300"
        />
      )}
      {preload}
    </div>
  );
}

function NameEditor({
  t,
  profile: p,
  canOperate,
  busy,
  onRename,
  hidePinnedMark = false,
}: {
  t: Messages;
  profile: BrowserProfile;
  canOperate: boolean;
  busy: boolean;
  onRename: (displayName: string) => void | Promise<void>;
  /** Card view shows the pinned state on the picture corner icon
   * instead, so the name-row mark is only for list rows. */
  hidePinnedMark?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(p.displayName);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);

  useEffect(() => {
    if (!editing) return;
    const id = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(id);
  }, [editing]);

  const startEdit = () => {
    cancelRef.current = false;
    setDraft(p.displayName);
    setEditing(true);
  };

  const submit = () => {
    if (cancelRef.current) return;
    const trimmed = draft.trim();
    setEditing(false);
    if (!trimmed || trimmed === p.displayName) return;
    void onRename(trimmed);
  };

  const cancel = () => {
    cancelRef.current = true;
    setEditing(false);
  };

  if (editing) {
    return (
      <span
        className="flex min-w-0 flex-1 items-center"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {/* Content-fit width while editing, same sizer trick as
            the detail page's name input. */}
        <span className="inline-grid min-w-16 max-w-full">
          <span
            aria-hidden
            className="invisible col-start-1 row-start-1 min-w-0 overflow-hidden pr-5 pl-2 text-sm whitespace-pre"
          >
            {draft || " "}
          </span>
          <Input
            ref={inputRef}
            size={1}
            value={draft}
            aria-label={t.name}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={submit}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancel();
              }
            }}
            className="col-start-1 row-start-1 h-7 min-w-0 px-2 text-sm"
          />
        </span>
      </span>
    );
  }

  return (
    <span className="flex min-w-0 flex-1 items-center gap-1">
      <span
        className="min-w-0 truncate text-sm font-medium tracking-tight"
        title={p.displayName}
      >
        {p.displayName}
      </span>
      {p.pinned && !hidePinnedMark && (
        <span
          title={t.pinToTop}
          aria-label={t.pinToTop}
          className="inline-flex shrink-0 text-primary"
        >
          <Pin className="size-3.5 fill-current text-primary" aria-hidden />
        </span>
      )}
      {canOperate && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t.rename}
          title={t.rename}
          disabled={busy}
          className="shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            startEdit();
          }}
        >
          <Pencil />
        </Button>
      )}
    </span>
  );
}

/**
 * State toggle in a card picture's top-right corner cluster (pin /
 * resident), beside the fullscreen corner icon. The active state
 * stays visible in the brand color with a filled glyph; the
 * inactive state reveals on hover and stays visible on small
 * (touch) viewports — the fullscreen icon's reveal rule.
 */
function CardCornerToggle({
  label,
  pressed,
  disabled,
  onToggle,
  children,
}: {
  label: string;
  pressed: boolean;
  disabled: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "transition-opacity duration-200",
        pressed
          ? "opacity-100"
          : "opacity-100 lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100",
      )}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="secondary"
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            className={cn(
              "shadow-sm",
              pressed
                ? "text-primary hover:text-primary"
                : "text-muted-foreground",
            )}
            onClick={onToggle}
          >
            {children}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </span>
  );
}

/**
 * Read-only corner marker for editions without the toggle
 * capability; same footprint as CardCornerToggle.
 */
function CardCornerMark({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <span
      title={label}
      aria-label={label}
      className="flex size-7 items-center justify-center rounded-lg bg-secondary text-primary shadow-sm"
    >
      {children}
    </span>
  );
}

function ProxyPopover({
  t,
  profile: p,
  canEdit,
  running,
  onSave,
}: {
  t: Messages;
  profile: BrowserProfile;
  canEdit: boolean;
  running: boolean;
  onSave: (proxyUri: string | null) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const initialRef = useRef("");

  const exitLabel =
    p.state === "unknown"
      ? `${p.nodeId ?? t.node} · ${t.nodeOffline}`
      : p.region || p.proxyHost || t.direct;

  if (!canEdit) return <span>{exitLabel}</span>;

  const handleOpenChange = (next: boolean) => {
    if (next) {
      const initial = p.proxyUriMasked ?? "";
      initialRef.current = initial;
      setValue(initial);
      setError("");
    }
    setOpen(next);
  };

  const submit = async () => {
    if (saving) return;
    const trimmed = value.trim();
    if (trimmed === initialRef.current.trim()) {
      setOpen(false);
      return;
    }
    if (trimmed && !isValidProxy(trimmed)) {
      setError(t.proxyInvalid);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave(trimmed === "" ? null : trimmed);
      setOpen(false);
    } catch (e) {
      setError(apiErrorText(e, t, t.actionFailed));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <span
          role="button"
          tabIndex={0}
          aria-label={t.proxy}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handleOpenChange(true);
            }
          }}
          className="-mx-0.5 inline cursor-pointer rounded-sm px-0.5 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {exitLabel}
        </span>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        className="w-80"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="text-xs text-muted-foreground">
          {t.proxyOfName(p.displayName)}
        </div>
        <div className="flex items-center gap-1">
          <Input
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setOpen(false);
              }
            }}
            placeholder={t.proxyPlaceholder}
            aria-label={t.proxy}
            spellCheck={false}
            disabled={saving}
            className="h-8 flex-1 font-mono text-xs"
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                aria-label={t.check}
                disabled={saving}
                onClick={() => void submit()}
              >
                {saving ? <Loader2 className="animate-spin" /> : <Check />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t.check}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={t.cancel}
                disabled={saving}
                onClick={() => setOpen(false)}
              >
                <X />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t.cancel}</TooltipContent>
          </Tooltip>
        </div>
        {running && (
          <p className="text-xs text-muted-foreground">
            {t.proxyAppliesNextStart}
          </p>
        )}
        {error && <p className="text-xs text-destructive">{error}</p>}
      </PopoverContent>
    </Popover>
  );
}

function ProfileMeta({
  t,
  profile: p,
  controller,
  pillText,
  runtimeSeconds,
  canOperate,
  proxyWhileRunning,
  onSaveProxy,
}: {
  t: Messages;
  profile: BrowserProfile;
  controller: BrowserController;
  pillText: string;
  runtimeSeconds: number | null;
  canOperate: boolean;
  proxyWhileRunning: boolean;
  onSaveProxy: (proxyUri: string | null) => Promise<void>;
}) {
  const running = p.state === "running";
  let whoText: string | null = null;
  if (running) {
    if (controller === "automation") whoText = t.aiOperating;
    else if (controller === "human")
      whoText = p.lease?.holder
        ? t.humanTakingOver(p.lease.holder)
        : t.humanTakeover;
    else if (controller === "idle") whoText = t.controllerIdle;
  }
  const pillHasHolder =
    running && controller === "human" && Boolean(p.lease?.holder);
  const showWho =
    whoText !== null && !pillHasHolder && whoText !== pillText;

  const engine = engineLabel(p.engine);
  const parts: ReactNode[] = [];
  if (showWho && whoText) {
    parts.push(
      <span key="who" className="text-foreground/70">
        {whoText}
      </span>,
    );
  }
  if (engine) {
    parts.push(<span key="engine">{engine}</span>);
  }
  parts.push(
    <span key="exit">
      <ProxyPopover
        t={t}
        profile={p}
        canEdit={canOperate && (!running || proxyWhileRunning)}
        running={running}
        onSave={onSaveProxy}
      />
    </span>,
  );
  if (running && runtimeSeconds != null) {
    parts.push(
      <span
        key="runtime"
        className="font-mono tabular-nums"
        title={t.runningFor}
      >
        {formatRuntime(t, runtimeSeconds)}
      </span>,
    );
  }
  if (p.resident) {
    parts.push(
      <span key="resident" className="text-muted-foreground/70">
        {t.resident}
      </span>,
    );
  }

  return (
    <div className="truncate text-xs leading-4 text-muted-foreground">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <span aria-hidden> · </span>}
          {part}
        </Fragment>
      ))}
    </div>
  );
}

function RowActions({
  t,
  profile: p,
  pending,
  busyAction,
  canOperate,
  onStart,
  onStop,
}: {
  t: Messages;
  profile: BrowserProfile;
  pending?: PendingState;
  busyAction?: string;
  canOperate: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const transitioning = Boolean(pending) || p.state === "starting";
  const actionBusy = busyAction === "start" || busyAction === "stop";
  if (transitioning || actionBusy) {
    return (
      <span className="inline-flex size-7 shrink-0 items-center justify-center text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
      </span>
    );
  }
  if (p.state === "running") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t.stop}
            disabled={!canOperate || Boolean(busyAction)}
            className="text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={(e) => {
              e.stopPropagation();
              onStop();
            }}
          >
            <Square />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t.stop}</TooltipContent>
      </Tooltip>
    );
  }
  if (p.state === "stopped" || p.state === "failed") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t.start}
            disabled={!canOperate || Boolean(busyAction)}
            className="text-primary hover:bg-primary/10 hover:text-primary"
            onClick={(e) => {
              e.stopPropagation();
              onStart();
            }}
          >
            <Play />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t.start}</TooltipContent>
      </Tooltip>
    );
  }
  return null;
}

interface ListCache {
  profiles: BrowserProfile[];
  totalSize: number | null;
  nextToken: string | null;
  savedAt: number;
}
const listCache = new WeakMap<BrowserAdapter, ListCache>();
const LIST_CACHE_TTL_MS = 120_000;

interface UiStateCache {
  query: string;
  filter: Filter;
  scrollY: number;
}
const uiStateCache = new WeakMap<BrowserAdapter, UiStateCache>();

export function clearBrowserListCache(adapter: BrowserAdapter): void {
  listCache.delete(adapter);
  uiStateCache.delete(adapter);
}

function readListCache(adapter: BrowserAdapter): ListCache | null {
  const cached = listCache.get(adapter);
  if (!cached || Date.now() - cached.savedAt > LIST_CACHE_TTL_MS)
    return null;
  return cached;
}

function readUiState(adapter: BrowserAdapter): UiStateCache | undefined {
  return uiStateCache.get(adapter);
}

export function BrowserList({
  adapter,
  locale,
  canOperate = true,
  toast,
  onOpen,
  onCreate,
  onProfilesChange,
  onLoadError,
  reloadKey = 0,
  pollMs = FALLBACK_POLL_INTERVAL_MS,
  active = true,
  detailUrl,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  canOperate?: boolean;
  toast?: ToastFn;
  onOpen: (profile: BrowserProfile) => void;
  onCreate?: () => void;
  onProfilesChange?: (profiles: BrowserProfile[]) => void;
  onLoadError?: (error: unknown) => void;
  reloadKey?: number;
  pollMs?: number;
  active?: boolean;
  detailUrl?: (profile: BrowserProfile) => string;
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const openUpgrade = useUpgradeGate();
  const [initial] = useState(() => ({
    list: readListCache(adapter),
    ui: readUiState(adapter),
  }));
  const [profiles, setProfiles] = useState<BrowserProfile[]>(
    () => initial.list?.profiles ?? [],
  );
  const [query, setQuery] = useState(() => initial.ui?.query ?? "");
  const [filter, setFilter] = useState<Filter>(
    () => initial.ui?.filter ?? "all",
  );
  const [view, setView] = useState<ListView>(readViewPreference);
  const [creating, setCreating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<BrowserProfile | null>(
    null,
  );
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [controllers, setControllers] = useState<
    Record<string, BrowserController>
  >({});
  const [snapshotsFor, setSnapshotsFor] = useState<BrowserProfile | null>(
    null,
  );
  const [cloneSource, setCloneSource] = useState<BrowserProfile | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [batchBusy, setBatchBusy] = useState<string | null>(null);
  const [batchFailure, setBatchFailure] = useState<{
    count: number;
    details: string;
    action: "start" | "stop";
  } | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(() => initial.list !== null);
  const [totalSize, setTotalSize] = useState<number | null>(
    () => initial.list?.totalSize ?? null,
  );
  const [nextToken, setNextToken] = useState<string | null>(
    () => initial.list?.nextToken ?? null,
  );
  const [showSkeleton, setShowSkeleton] = useState(false);
  const loadSeqRef = useRef(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [pendingState, setPendingState] = useState<
    Record<string, PendingState>
  >({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const lastActionRef = useRef<Record<string, () => void>>({});
  const startedAtRef = useRef<Map<string, number>>(new Map());
  const [now, setNow] = useState(() => Date.now());
  const [bumpAt, setBumpAt] = useState<Record<string, number>>({});
  const prevStatesRef = useRef<Record<string, BrowserState>>({});
  const profilesRef = useRef<BrowserProfile[]>(profiles);
  const queryRef = useRef(query);
  const filterRef = useRef(filter);
  queryRef.current = query;
  filterRef.current = filter;

  useEffect(() => {
    profilesRef.current = profiles;
  }, [profiles]);

  useEffect(() => {
    if (loaded) {
      setShowSkeleton(false);
      return;
    }
    const timer = setTimeout(() => setShowSkeleton(true), 200);
    return () => clearTimeout(timer);
  }, [loaded]);

  useEffect(() => {
    if (!loaded) return;
    listCache.set(adapter, {
      profiles,
      totalSize,
      nextToken,
      savedAt: Date.now(),
    });
  }, [adapter, loaded, profiles, totalSize, nextToken]);

  useEffect(() => {
    const ui = uiStateCache.get(adapter);
    uiStateCache.set(adapter, {
      query,
      filter,
      scrollY:
        ui?.scrollY ??
        (typeof window !== "undefined" ? window.scrollY : 0),
    });
  }, [adapter, query, filter]);

  useEffect(() => {
    const onScroll = () => {
      const ui = uiStateCache.get(adapter);
      if (ui) {
        ui.scrollY = window.scrollY;
      } else {
        uiStateCache.set(adapter, {
          query: queryRef.current,
          filter: filterRef.current,
          scrollY: window.scrollY,
        });
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [adapter]);

  useEffect(() => {
    const y = initial.ui?.scrollY ?? 0;
    if (y > 0) {
      requestAnimationFrame(() => window.scrollTo(0, y));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    onProfilesChange?.(profiles);
  }, [profiles, onProfilesChange]);

  useEffect(() => {
    setSelected((prev) => {
      const kept = new Set(
        [...prev].filter((id) => profiles.some((p) => p.id === id)),
      );
      return kept.size === prev.size ? prev : kept;
    });
  }, [profiles]);

  useEffect(() => {
    if (selected.size === 0) setBatchFailure(null);
  }, [selected.size]);

  useEffect(() => {
    const map = startedAtRef.current;
    const runningIds = new Set(
      profiles.filter((p) => p.state === "running").map((p) => p.id),
    );
    let changed = false;
    for (const id of [...map.keys()]) {
      if (!runningIds.has(id)) {
        map.delete(id);
        changed = true;
      }
    }
    const stamp = Date.now();
    for (const id of runningIds) {
      if (!map.has(id)) {
        map.set(id, stamp);
        changed = true;
      }
    }
    if (changed) setNow(stamp);
  }, [profiles]);

  useVisiblePolling(
    () => setNow(Date.now()),
    30_000,
    profiles.some((p) => p.state === "running"),
  );

  useEffect(() => {
    const prev = prevStatesRef.current;
    const next: Record<string, BrowserState> = {};
    const changed: Record<string, number> = {};
    let any = false;
    const stamp = Date.now();
    for (const p of profiles) {
      next[p.id] = p.state;
      if (p.id in prev && prev[p.id] !== p.state) {
        changed[p.id] = stamp;
        any = true;
      }
    }
    prevStatesRef.current = next;
    if (any) setBumpAt((current) => ({ ...current, ...changed }));
  }, [profiles]);

  useAccountEvents(adapter, (event) => {
    if (event.type === "profile-upsert") {
      const prev = profilesRef.current;
      const exists = prev.some((p) => p.id === event.profile.id);
      const next = exists
        ? mergeProfiles(
            prev,
            prev.map((p) =>
              p.id === event.profile.id ? event.profile : p,
            ),
          )
        : [...prev, event.profile];
      profilesRef.current = next;
      setProfiles(next);
      if (!exists) {
        setTotalSize((size) => (size == null ? size : size + 1));
      }
    } else {
      const prev = profilesRef.current;
      const next = prev.filter((p) => p.id !== event.profileId);
      if (next.length === prev.length) return;
      profilesRef.current = next;
      setProfiles(next);
      setTotalSize((size) =>
        size == null ? size : Math.max(next.length, size - 1),
      );
    }
  });

  const fetchPage = useCallback(
    async (token?: string, knownVersion?: string) => {
      if (!caps.serverSearch && !caps.pagination)
        return adapter.list(
          knownVersion ? { knownVersion } : undefined,
        );
      return adapter.list({
        query: query.trim() || undefined,
        state:
          filter === "running" || filter === "ai" || filter === "human"
            ? "running"
            : undefined,
        pageToken: token,
        pageSize: 200,
        knownVersion,
      });
    },
    [adapter, caps.serverSearch, caps.pagination, query, filter],
  );

  const listVersionRef = useRef<string | undefined>(undefined);

  const load = useCallback(
    async (opts?: { poll?: boolean }) => {
      const seq = ++loadSeqRef.current;
      const knownVersion = opts?.poll ? listVersionRef.current : undefined;
      if (!opts?.poll) listVersionRef.current = undefined;
      try {
        const result = await fetchPage(undefined, knownVersion);
        if (seq !== loadSeqRef.current) return;
        if (result.version) listVersionRef.current = result.version;
        if (result.notModified) {
          setError("");
          return;
        }
        setProfiles((prev) => mergeProfiles(prev, result.profiles));
        setTotalSize(result.totalSize ?? result.profiles.length);
        setNextToken(result.nextPageToken ?? null);
        setControllers({});
        setError("");
      } catch (e) {
        if (seq !== loadSeqRef.current) return;
        setError(apiErrorText(e, t, t.loadFailed));
        onLoadError?.(e);
      } finally {
        if (seq === loadSeqRef.current) setLoaded(true);
      }
    },
    [fetchPage, t, onLoadError],
  );

  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, query, reloadKey]);

  useEffect(() => {
    if (!loaded) return;
    const runningIds = profiles
      .filter((p) => p.state === "running" && p.controller === "unknown")
      .map((p) => p.id)
      .filter((id) => !(id in controllers));
    if (!runningIds.length) return;
    let cancelled = false;
    const entries: Array<readonly [string, BrowserController]> = [];
    let cursor = 0;
    const workerCount = Math.min(6, runningIds.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (!cancelled && cursor < runningIds.length) {
        const id = runningIds[cursor++]!;
        try {
          const detail = await adapter.get(id);
          entries.push([id, detail.controller]);
        } catch {
          entries.push([id, "unknown"]);
        }
      }
    });
    void Promise.all(workers).then(() => {
      if (!cancelled)
        setControllers((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    });
    return () => {
      cancelled = true;
    };
  }, [loaded, profiles, controllers, adapter]);

  useVisiblePolling(
    () => {
      if (!nextToken) void load({ poll: true });
    },
    pollMs,
    Boolean(pollMs) && active,
  );

  useEffect(() => {
    if (!caps.quota || !adapter.usage) return;
    adapter
      .usage()
      .then(setUsage)
      .catch(() => setUsage(null));
  }, [adapter, caps.quota, profiles.length]);

  const loadMore = async () => {
    if (!nextToken) return;
    setLoadingMore(true);
    try {
      const result = await fetchPage(nextToken);
      setProfiles((list) => [...list, ...result.profiles]);
      setTotalSize(result.totalSize ?? totalSize);
      setNextToken(result.nextPageToken ?? null);
    } catch (e) {
      setError(apiErrorText(e, t, t.loadFailed));
    } finally {
      setLoadingMore(false);
    }
  };

  const clearRowError = (id: string) => {
    setRowErrors((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const cacheUiNow = () => {
    uiStateCache.set(adapter, {
      query: queryRef.current,
      filter: filterRef.current,
      scrollY:
        typeof window !== "undefined"
          ? window.scrollY
          : (uiStateCache.get(adapter)?.scrollY ?? 0),
    });
  };

  const act = async (
    profile: BrowserProfile,
    action: string,
    fn: () => Promise<unknown>,
    done?: string,
  ) => {
    clearRowError(profile.id);
    setBusy((prev) => ({ ...prev, [profile.id]: action }));
    setError("");
    try {
      await fn();
      clearBrowserListCache(adapter);
      cacheUiNow();
      await load();
      if (done) toast?.(done, "success");
    } catch (e) {
      const reason = errorReason(e);
      if (
        openUpgrade &&
        action === "resident" &&
        (reason === "RESIDENT_SLOTS_EXCEEDED" ||
          reason === "RESIDENT_SLOTS_EXHAUSTED")
      ) {
        openUpgrade("resident-slots");
        return;
      }
      const message = apiErrorText(e, t, t.actionFailed);
      if (toast) toast(message, "error");
      else setError(message);
    } finally {
      setBusy((prev) => {
        const next = { ...prev };
        delete next[profile.id];
        return next;
      });
    }
  };

  const mergeSingle = async (id: string) => {
    try {
      const updated = await adapter.get(id);
      setProfiles((prev) =>
        mergeProfiles(
          prev,
          prev.map((p) => (p.id === id ? updated : p)),
        ),
      );
    } catch {
      await load();
    }
  };

  const startRow = async (id: string) => {
    lastActionRef.current[id] = () => void startRow(id);
    clearRowError(id);
    setPendingState((prev) => ({ ...prev, [id]: "starting" }));
    try {
      await adapter.start(id);
      setPendingState((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      await mergeSingle(id);
    } catch (e) {
      setPendingState((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      const reason = errorReason(e);
      if (openUpgrade && reason === "ACTIVE_HOURS_EXCEEDED") {
        openUpgrade("active-hours");
        return;
      }
      if (openUpgrade && reason === "CONCURRENT_LIMIT_EXCEEDED") {
        openUpgrade("concurrency");
        return;
      }
      const message = apiErrorText(e, t, t.rowActionFailed);
      setRowErrors((prev) => ({ ...prev, [id]: message }));
    }
  };

  const stopRow = async (id: string) => {
    lastActionRef.current[id] = () => void stopRow(id);
    clearRowError(id);
    setPendingState((prev) => ({ ...prev, [id]: "stopping" }));
    try {
      await adapter.stop(id);
      setPendingState((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      await mergeSingle(id);
    } catch (e) {
      setPendingState((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      const message = apiErrorText(e, t, t.rowActionFailed);
      setRowErrors((prev) => ({ ...prev, [id]: message }));
    }
  };

  const renameRow = async (profile: BrowserProfile, displayName: string) => {
    clearRowError(profile.id);
    setBusy((prev) => ({ ...prev, [profile.id]: "rename" }));
    try {
      await adapter.update(profile.id, { displayName });
      await mergeSingle(profile.id);
    } catch (e) {
      const message = apiErrorText(e, t, t.actionFailed);
      if (toast) toast(message, "error");
      setRowErrors((prev) => ({ ...prev, [profile.id]: message }));
    } finally {
      setBusy((prev) => {
        const next = { ...prev };
        delete next[profile.id];
        return next;
      });
    }
  };

  const saveProxy = async (
    profile: BrowserProfile,
    proxyUri: string | null,
  ) => {
    clearRowError(profile.id);
    await adapter.update(profile.id, { proxyUri });
    await mergeSingle(profile.id);
  };

  const runBatch = async (action: "start" | "stop", ids: string[]) => {
    setBatchBusy(action);
    setError("");
    setBatchFailure(null);
    try {
      const { results } = await adapter.batch(action, ids);
      clearBrowserListCache(adapter);
      cacheUiNow();
      await load();
      const failed = results.filter((r) => !r.ok);
      const failedIds = new Set(failed.map((r) => r.id));
      setSelected((prev) =>
        new Set([...prev].filter((id) => failedIds.has(id))),
      );
      if (failed.length) {
        const details = failed
          .map((r) => {
            const name =
              profilesRef.current.find((p) => p.id === r.id)?.displayName ??
              r.id;
            return `${name} · ${r.error ?? t.actionFailed}`;
          })
          .join("; ");
        setBatchFailure({ count: failed.length, details, action });
      }
    } catch (e) {
      const message = apiErrorText(e, t, t.actionFailed);
      if (toast) toast(message, "error");
      else setError(message);
    } finally {
      setBatchBusy(null);
    }
  };

  const batchDelete = async () => {
    setBatchBusy("delete");
    try {
      const { results } = await adapter.batch("delete", [...selected]);
      clearBrowserListCache(adapter);
      cacheUiNow();
      await load();
      const failed = results.filter((r) => !r.ok);
      setSelected(new Set(failed.map((r) => r.id)));
      if (failed.length) {
        const message = failed.map((r) => r.error ?? r.id).join("; ");
        if (toast) toast(message, "error");
        else setError(message);
      }
    } catch (e) {
      const message = apiErrorText(e, t, t.actionFailed);
      if (toast) toast(message, "error");
      else setError(message);
    } finally {
      setBatchBusy(null);
      setConfirmBatchDelete(false);
    }
  };

  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const controllerOf = (p: BrowserProfile): BrowserController =>
    p.controller !== "unknown"
      ? p.controller
      : (controllers[p.id] ?? "unknown");

  const sorted = sortProfiles(profiles);
  const needle = query.trim().toLowerCase();
  const shown = sorted.filter((p) => {
    const controller = controllerOf(p);
    if (!profileMatchesFilter(profilePill(p, controller), filter)) return false;
    if (!needle || caps.serverSearch) return true;
    const [line1, line2] = browserMeta(t, p);
    return [
      p.displayName,
      p.timezone,
      p.language,
      p.state,
      line1,
      line2,
      ...p.tags,
    ].some((value) => value.toLowerCase().includes(needle));
  });

  const counts: Record<Filter, number> = {
    all: profiles.length,
    running: profiles.filter((p) => p.state === "running").length,
    ai: profiles.filter(
      (p) => p.state === "running" && controllerOf(p) === "automation",
    ).length,
    human: profiles.filter(
      (p) => p.state === "running" && controllerOf(p) === "human",
    ).length,
    failed: profiles.filter(
      (p) => p.state === "failed" || p.state === "unknown",
    ).length,
    stopped: profiles.filter((p) => p.state === "stopped").length,
  };

  const isEmpty =
    loaded && !profiles.length && !query.trim() && filter === "all";
  const openCreate = () => (onCreate ? onCreate() : setCreating(true));

  const filterOptions: readonly (readonly [Filter, string])[] = [
    ["all", t.all],
    ["running", t.running],
    ["ai", t.aiOperating],
    ["human", t.humanTakeover],
    ["failed", t.abnormal],
    ["stopped", t.stopped],
  ];

  let quotaWarning: string | null = null;
  if (
    caps.quota &&
    usage &&
    usage.activeHoursLimit != null &&
    usage.activeHoursLimit > 0 &&
    usage.activeHours >= usage.activeHoursLimit * 0.8
  ) {
    const active = usage.activeHours.toFixed(
      usage.activeHours % 1 ? 2 : 0,
    );
    quotaWarning = t.quotaHeadsUp(active, String(usage.activeHoursLimit));
  }

  const residentSelected = profiles.filter(
    (p) => selected.has(p.id) && p.resident,
  ).length;
  const selecting = selected.size > 0;

  const changeView = (next: ListView) => {
    setView(next);
    try {
      window.localStorage.setItem(LIST_VIEW_STORAGE_KEY, next);
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
  };

  // Watch / takeover live in the card's bottom action row (left end) and
  // in the list row's action area — never as an overlay on the picture,
  // which keeps only the fullscreen icon (top-right).
  const watchTakeoverActions = (
    p: BrowserProfile,
    pending?: PendingState,
  ) => {
    if (
      (p.state !== "running" &&
        p.state !== "failed" &&
        p.state !== "unknown") ||
      pending
    ) {
      return null;
    }
    const heldByOther =
      p.lease?.holderType === "human" &&
      p.lease?.heldBySelf === false &&
      Boolean(p.lease?.holder);
    const openTakeover = () => {
      setLiveIntent(p.id, "control");
      onOpen(p);
    };
    const takeoverButton = (
      <Button
        type="button"
        size="sm"
        variant="secondary"
        className="shadow-sm"
        onClick={openTakeover}
      >
        <Hand /> {t.takeover}
      </Button>
    );
    return (
      <span
        className="flex items-center gap-1.5"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="shadow-sm"
          onClick={() => onOpen(p)}
        >
          <Eye /> {t.watch}
        </Button>
        {canOperate &&
          p.state === "running" &&
          (heldByOther ? (
            <Tooltip>
              <TooltipTrigger asChild>{takeoverButton}</TooltipTrigger>
              <TooltipContent>
                {t.humanTakingOver(p.lease!.holder!)}
              </TooltipContent>
            </Tooltip>
          ) : (
            takeoverButton
          ))}
      </span>
    );
  };

  const moreMenu = (p: BrowserProfile) => {
    return (
      <span onClick={(e) => e.stopPropagation()}>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t.more}
                  disabled={Boolean(busy[p.id])}
                  className="shrink-0 text-muted-foreground"
                >
                  <MoreVertical />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{t.more}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end">
            {canOperate && caps.pin && (
              <DropdownMenuItem
                onClick={() =>
                  void act(p, "pin", () =>
                    adapter.update(p.id, { pinned: !p.pinned }),
                  )
                }
              >
                {p.pinned ? <ArrowDownToLine /> : <ArrowUpToLine />}{" "}
                {p.pinned ? t.unpin : t.pinToTop}
              </DropdownMenuItem>
            )}
            {canOperate && (
              <DropdownMenuItem onClick={() => setCloneSource(p)}>
                <Copy /> {t.clone}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => setSnapshotsFor(p)}>
              <Camera /> {t.snapshots}
            </DropdownMenuItem>
            {canOperate && caps.resident && (
              <DropdownMenuCheckboxItem
                checked={Boolean(p.resident)}
                onCheckedChange={() =>
                  void act(p, "resident", () =>
                    adapter.update(p.id, { resident: !p.resident }),
                  )
                }
              >
                <House /> {t.resident}
              </DropdownMenuCheckboxItem>
            )}
            {canOperate && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={p.state === "running"}
                  onClick={() => setConfirmDelete(p)}
                >
                  <Trash2 /> {t.delete}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    );
  };

  const renderRowError = (p: BrowserProfile, rowError?: string) => {
    if (!rowError) return null;
    return (
      <div className="flex items-center gap-1 px-4 pt-1 text-xs text-destructive">
        <span className="min-w-0 truncate">{rowError}</span>
        {canOperate && lastActionRef.current[p.id] && (
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto shrink-0 px-0 text-destructive"
            onClick={(e) => {
              e.stopPropagation();
              lastActionRef.current[p.id]?.();
            }}
          >
            {t.retry}
          </Button>
        )}
      </div>
    );
  };

  const profileRuntime = (p: BrowserProfile): number | null => {
    const serverStarted = p.startedAt ? Date.parse(p.startedAt) : NaN;
    const startedAt = Number.isNaN(serverStarted)
      ? startedAtRef.current.get(p.id)
      : serverStarted;
    return startedAt != null ? Math.max(0, (now - startedAt) / 1000) : null;
  };

  const renderCard = (p: BrowserProfile) => {
    const controller = controllerOf(p);
    const pillProfile = profilePill(p, controller);
    const pending = pendingState[p.id];
    const rowError = rowErrors[p.id];
    const isSelected = selected.has(p.id);
    const runtimeSeconds = profileRuntime(p);
    const href = detailUrl?.(p);
    return (
      <div
        key={p.id}
        role="button"
        tabIndex={0}
        onClick={() => onOpen(p)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen(p);
          }
        }}
        className={cn(
          "group relative cursor-pointer overflow-hidden rounded-xl border bg-card transition-colors hover:border-input focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          isSelected && "border-primary",
        )}
      >
        <div className="relative aspect-[16/10] overflow-hidden bg-muted">
          <ProfileThumb
            adapter={adapter}
            profile={p}
            t={t}
            pending={pending}
            bumpAt={bumpAt[p.id]}
            rowError={rowError}
          />
          {canOperate && (
            <span
              className={cn(
                "absolute top-2 left-2 z-10 transition-opacity focus-within:opacity-100",
                selecting
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100",
              )}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <Checkbox
                aria-label={p.displayName}
                checked={isSelected}
                onCheckedChange={() => toggleSelected(p.id)}
              />
            </span>
          )}
          <div
            className="absolute top-2 right-2 z-10 flex items-center gap-1.5"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {caps.pin &&
              (canOperate ? (
                <CardCornerToggle
                  label={p.pinned ? t.unpin : t.pinToTop}
                  pressed={Boolean(p.pinned)}
                  disabled={Boolean(busy[p.id])}
                  onToggle={() =>
                    void act(p, "pin", () =>
                      adapter.update(p.id, { pinned: !p.pinned }),
                    )
                  }
                >
                  <Pin className={cn(p.pinned && "fill-current")} />
                </CardCornerToggle>
              ) : (
                p.pinned && (
                  <CardCornerMark label={t.pinToTop}>
                    <Pin className="size-4 fill-current" aria-hidden />
                  </CardCornerMark>
                )
              ))}
            {caps.resident &&
              (canOperate ? (
                <CardCornerToggle
                  label={t.resident}
                  pressed={Boolean(p.resident)}
                  disabled={Boolean(busy[p.id])}
                  onToggle={() =>
                    void act(p, "resident", () =>
                      adapter.update(p.id, { resident: !p.resident }),
                    )
                  }
                >
                  <House className={cn(p.resident && "fill-current")} />
                </CardCornerToggle>
              ) : (
                p.resident && (
                  <CardCornerMark label={t.resident}>
                    <House className="size-4 fill-current" aria-hidden />
                  </CardCornerMark>
                )
              ))}
            {href && (
              <span className="opacity-100 transition-opacity duration-200 lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      asChild
                      size="icon-sm"
                      variant="secondary"
                      aria-label={t.playerFullscreen}
                      className="shadow-sm"
                    >
                      <a href={href} target="_blank" rel="noreferrer">
                        <Maximize />
                      </a>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{t.playerFullscreen}</TooltipContent>
                </Tooltip>
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 px-4 pt-3">
          <NameEditor
            t={t}
            profile={p}
            canOperate={canOperate}
            busy={Boolean(busy[p.id])}
            onRename={(name) => renameRow(p, name)}
            hidePinnedMark
          />
          <StatusPill t={t} profile={pillProfile} pending={pending} />
        </div>
        {renderRowError(p, rowError)}
        <div className="px-4 pt-1">
          <ProfileMeta
            t={t}
            profile={p}
            controller={controller}
            pillText={statusLabel(t, pillProfile, pending)}
            runtimeSeconds={runtimeSeconds}
            canOperate={canOperate}
            proxyWhileRunning={Boolean(caps.proxyWhileRunning)}
            onSaveProxy={(proxyUri) => saveProxy(p, proxyUri)}
          />
        </div>
        <div className="flex items-center justify-between gap-1 px-4 pt-2 pb-3">
          {watchTakeoverActions(p, pending) ?? <span />}
          <div className="flex items-center gap-1">
            {moreMenu(p)}
            <RowActions
              t={t}
              profile={p}
              pending={pending}
              busyAction={busy[p.id]}
              canOperate={canOperate}
              onStart={() => void startRow(p.id)}
              onStop={() => void stopRow(p.id)}
            />
          </div>
        </div>
      </div>
    );
  };

  const renderListRow = (p: BrowserProfile) => {
    const controller = controllerOf(p);
    const pillProfile = profilePill(p, controller);
    const pending = pendingState[p.id];
    const rowError = rowErrors[p.id];
    const isSelected = selected.has(p.id);
    const runtimeSeconds = profileRuntime(p);
    return (
      <div
        key={p.id}
        role="button"
        tabIndex={0}
        onClick={() => onOpen(p)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen(p);
          }
        }}
        className={cn(
          "group relative flex cursor-pointer items-center gap-3 rounded-lg border bg-card p-2 pr-3 transition-colors hover:border-input focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          isSelected && "border-primary",
        )}
      >
        <div className="relative aspect-[16/10] w-24 shrink-0 overflow-hidden rounded-md bg-muted">
          <ProfileThumb
            adapter={adapter}
            profile={p}
            t={t}
            pending={pending}
            bumpAt={bumpAt[p.id]}
            rowError={rowError}
            compact
          />
          {canOperate && (
            <span
              className={cn(
                "absolute top-1 left-1 z-10 transition-opacity focus-within:opacity-100",
                selecting
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100",
              )}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <Checkbox
                aria-label={p.displayName}
                checked={isSelected}
                onCheckedChange={() => toggleSelected(p.id)}
              />
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1">
            <NameEditor
              t={t}
              profile={p}
              canOperate={canOperate}
              busy={Boolean(busy[p.id])}
              onRename={(name) => renameRow(p, name)}
            />
          </div>
          {renderRowError(p, rowError)}
          <ProfileMeta
            t={t}
            profile={p}
            controller={controller}
            pillText={statusLabel(t, pillProfile, pending)}
            runtimeSeconds={runtimeSeconds}
            canOperate={canOperate}
            proxyWhileRunning={Boolean(caps.proxyWhileRunning)}
            onSaveProxy={(proxyUri) => saveProxy(p, proxyUri)}
          />
        </div>
        <StatusPill
          t={t}
          profile={pillProfile}
          pending={pending}
          className="w-24 justify-start"
        />
        <div className="flex shrink-0 items-center gap-1">
          {watchTakeoverActions(p, pending)}
          {moreMenu(p)}
          <RowActions
            t={t}
            profile={p}
            pending={pending}
            busyAction={busy[p.id]}
            canOperate={canOperate}
            onStart={() => void startRow(p.id)}
            onStop={() => void stopRow(p.id)}
          />
        </div>
      </div>
    );
  };

  return (
    <TooltipProvider>
      <section className={selected.size > 0 ? "pb-28" : undefined}>
        <PageHeader title={t.browsers}>
          <InputGroup className="w-full sm:w-64">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              placeholder={t.searchPlaceholder}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label={t.search}
            />
          </InputGroup>
          <div className="flex h-8 items-center gap-0.5 rounded-md bg-muted p-0.5">
            {(["card", "list"] as const).map((value) => {
              const label = value === "card" ? t.grid : t.list;
              return (
                <Tooltip key={value}>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={label}
                      aria-pressed={view === value}
                      className={cn(
                        "size-7 rounded-sm",
                        view === value
                          ? "bg-popover text-foreground shadow-sm hover:bg-popover"
                          : "text-muted-foreground",
                      )}
                      onClick={() => changeView(value)}
                    >
                      {value === "card" ? <LayoutGrid /> : <ListIcon />}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{label}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
          {canOperate && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  aria-label={t.newBrowser}
                  onClick={openCreate}
                >
                  <Plus />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t.newBrowser}</TooltipContent>
            </Tooltip>
          )}
        </PageHeader>

        <div className="mb-5 flex items-end justify-between gap-4 border-b border-border">
          <div className="flex min-w-0 items-center gap-6 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {filterOptions.map(([key, label]) => (
              <Button
                key={key}
                type="button"
                variant="ghost"
                aria-pressed={filter === key}
                className={cn(
                  "h-auto shrink-0 rounded-none border-x-0 border-t-0 border-b-2 border-b-transparent px-0 py-2 text-sm font-medium text-muted-foreground hover:bg-transparent hover:text-foreground",
                  filter === key && "border-b-primary text-foreground",
                )}
                onClick={() => setFilter(key)}
              >
                {label}
                <span className="ml-1.5 font-mono text-xs text-muted-foreground">
                  {counts[key]}
                </span>
              </Button>
            ))}
          </div>
          {quotaWarning && (
            <p className="shrink-0 pb-2 text-xs text-[var(--vt-status-warn)]">
              {quotaWarning}
            </p>
          )}
        </div>

        {!canOperate && loaded && profiles.length > 0 && (
          <p className="mb-4 text-xs text-muted-foreground">
            {t.viewOnlyNotice}
          </p>
        )}

        {error && (
          <div className="mb-4">
            <ErrorRetry
              message={error}
              retryLabel={t.retry}
              onRetry={() => void load()}
            />
          </div>
        )}

        {!loaded && showSkeleton && !error && (
          <div
            className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
            aria-hidden
          >
            {Array.from({ length: 6 }, (_, i) => (
              <div
                key={i}
                className="overflow-hidden rounded-xl border border-border bg-card"
              >
                <Skeleton className="aspect-[16/10] w-full rounded-none" />
                <div className="space-y-2 p-4">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-full" />
                </div>
              </div>
            ))}
          </div>
        )}

        {loaded && shown.length > 0 && !error && (
          view === "card" ? (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {shown.map((p) => renderCard(p))}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {shown.map((p) => renderListRow(p))}
            </div>
          )
        )}

        {loaded && !shown.length && !error && (
          isEmpty ? (
            <div className="flex flex-col items-center justify-center gap-4 py-20 text-center">
              <p className="text-sm text-muted-foreground">{t.empty}</p>
              {canOperate && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      aria-label={t.newBrowser}
                      onClick={openCreate}
                    >
                      <Plus />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{t.newBrowser}</TooltipContent>
                </Tooltip>
              )}
            </div>
          ) : (
            <p className="py-16 text-center text-sm text-muted-foreground">
              {t.noMatch}
            </p>
          )
        )}

        {nextToken && (
          <div className="mt-4 text-center">
            <Button
              type="button"
              variant="outline"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore && <Loader2 className="animate-spin" />}
              {t.more} (
              {t.showingOf(profiles.length, totalSize ?? profiles.length)})
            </Button>
          </div>
        )}

        {canOperate && selected.size > 0 && (
          <div className="fixed bottom-6 left-1/2 z-40 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col items-center gap-1.5">
            {batchFailure && (
              <p className="max-w-full truncate rounded-md bg-popover px-2 py-1 text-xs text-destructive shadow-md ring-1 ring-border">
                {t.batchFailedSummary(
                  batchFailure.count,
                  batchFailure.details,
                  batchFailure.action,
                )}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-1.5 rounded-xl border border-border bg-popover px-3 py-2 text-sm shadow-lg">
              <span className="text-muted-foreground">
                {t.selectedCount(selected.size)}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="text-primary"
                disabled={batchBusy !== null}
                onClick={() =>
                  setSelected((prev) => {
                    const next = new Set(prev);
                    for (const p of shown) next.add(p.id);
                    return next;
                  })
                }
              >
                {t.selectAll}
              </Button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t.start}
                    disabled={batchBusy !== null}
                    className="text-primary hover:bg-primary/10 hover:text-primary"
                    onClick={() => void runBatch("start", [...selected])}
                  >
                    {batchBusy === "start" ? (
                      <Loader2 className="animate-spin" />
                    ) : (
                      <Play />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t.start}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t.stop}
                    disabled={batchBusy !== null}
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => void runBatch("stop", [...selected])}
                  >
                    {batchBusy === "stop" ? (
                      <Loader2 className="animate-spin" />
                    ) : (
                      <Square />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t.stop}</TooltipContent>
              </Tooltip>
              {residentSelected > 0 && (
                <span className="text-xs text-muted-foreground">
                  {t.containsResident(residentSelected)}
                </span>
              )}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="text-muted-foreground hover:text-destructive"
                disabled={batchBusy !== null}
                onClick={() => setConfirmBatchDelete(true)}
              >
                {t.deleteSelected}
              </Button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t.clearSelection}
                    disabled={batchBusy !== null}
                    onClick={() => {
                      setSelected(new Set());
                      setBatchFailure(null);
                    }}
                  >
                    <X />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t.clearSelection}</TooltipContent>
              </Tooltip>
            </div>
          </div>
        )}

        <ConfirmDialog
          open={confirmDelete !== null}
          title={t.confirmDeleteProfile(confirmDelete?.displayName ?? "")}
          description={t.deleteProfileBody}
          confirmLabel={
            confirmDelete && busy[confirmDelete.id] === "delete"
              ? t.deleting
              : t.delete
          }
          cancelLabel={t.cancel}
          busy={Boolean(confirmDelete && busy[confirmDelete.id])}
          onClose={() => setConfirmDelete(null)}
          onConfirm={() => {
            const target = confirmDelete;
            if (!target) return;
            void act(target, "delete", () => adapter.remove(target.id)).then(
              () => setConfirmDelete(null),
            );
          }}
        />
        <ConfirmDialog
          open={confirmBatchDelete}
          title={t.confirmDeleteSelected(selected.size)}
          description={t.deleteProfileBody}
          confirmLabel={batchBusy ? t.deleting : t.delete}
          cancelLabel={t.cancel}
          busy={batchBusy !== null}
          onClose={() => setConfirmBatchDelete(false)}
          onConfirm={() => void batchDelete()}
        />
        {!onCreate && (
          <CreateBrowserDialog
            adapter={adapter}
            locale={locale}
            open={creating}
            toast={toast}
            onClose={() => setCreating(false)}
            onCreated={load}
          />
        )}
        {snapshotsFor && (
          <SnapshotsDialog
            adapter={adapter}
            locale={locale}
            profileId={snapshotsFor.id}
            profileName={snapshotsFor.displayName}
            canOperate={canOperate}
            toast={toast}
            onClose={() => setSnapshotsFor(null)}
            onChanged={load}
          />
        )}
        {cloneSource && (
          <CloneBrowserDialog
            adapter={adapter}
            locale={locale}
            source={cloneSource}
            open={cloneSource !== null}
            toast={toast}
            onClose={() => setCloneSource(null)}
            onCloned={() => {
              clearBrowserListCache(adapter);
              cacheUiNow();
              void load();
            }}
          />
        )}
      </section>
    </TooltipProvider>
  );
}
