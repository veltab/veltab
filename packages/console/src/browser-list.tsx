/**
 * Browser status monitor (@veltab/console): one compact Card of
 * dense monitor rows (~56px) replaces the old card grid entirely.
 * Status is the first visual hierarchy, telemetry sits in the
 * middle, and quick actions / overflow menu sit on the right.
 * Thumbnails are fetched on demand only (open panel or a one-shot
 * refresh after a state change), never on a 15s list-wide poll.
 * Events drive list sync first with silent merges and a slow
 * fallback poll; optimistic start/stop rolls back per row. All data
 * flows through the BrowserAdapter; edition differences are
 * capabilities. No virtualization: the account cap is 100 profiles
 * and the rows are cheap to render.
 */
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import { Card } from "@veltab/ui/components/ui/card";
import { Checkbox } from "@veltab/ui/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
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
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@veltab/ui/components/ui/input-group";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@veltab/ui/components/ui/tabs";
import { cn } from "@veltab/ui/lib/utils";
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  Hand,
  Info,
  Loader2,
  Monitor,
  MoreVertical,
  Pin,
  PinOff,
  Play,
  Plus,
  Search,
  Square,
  Trash2,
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
  BrowserProfile,
  BrowserState,
  UsageSummary,
} from "./adapter";
import {
  browserMeta,
  engineLabel,
  ErrorRetry,
  FALLBACK_POLL_INTERVAL_MS,
  openRemoteWindow,
  platformLabel,
  ResidentPill,
  screenLabel,
  TagPill,
  useAccountEvents,
  useVisiblePolling,
} from "./browser-shared";
import { ConfirmDialog } from "./confirm-dialog";
import { CreateBrowserDialog } from "./create-browser-dialog";
import { messages, type Locale, type Messages } from "./i18n/index";
import { PageHeader } from "./page-header";
import { SnapshotsDialog } from "./snapshots-dialog";
import type { ToastFn } from "./toast";

type Filter = "all" | "running" | "ai" | "human" | "failed" | "stopped";

/**
 * Minimum gap between preview refreshes while the preview panel is
 * open, running, and on screen. One-shot refreshes (panel open, state
 * change) are separate from this poll.
 */
export const THUMB_MIN_INTERVAL_MS = 60_000;

type MonitorTone =
  | "error"
  | "offline"
  | "stopping"
  | "starting"
  | "human"
  | "ai"
  | "idle-run"
  | "stopped";

type PendingState = "starting" | "stopping";

function monitorStatus(
  t: Messages,
  profile: Pick<BrowserProfile, "state" | "controller" | "lease">,
  pending?: PendingState,
): { tone: MonitorTone; label: string } {
  if (profile.state === "failed") return { tone: "error", label: t.failed };
  if (profile.state === "unknown")
    return { tone: "offline", label: t.stateNodeOffline };
  if (pending === "stopping")
    return { tone: "stopping", label: t.stateStopping };
  if (profile.state === "starting" || pending === "starting")
    return { tone: "starting", label: t.starting };
  if (profile.state === "running" && profile.controller === "human") {
    return {
      tone: "human",
      label: profile.lease?.holder
        ? t.humanHolder(profile.lease.holder)
        : t.humanControl,
    };
  }
  if (profile.state === "running" && profile.controller === "automation")
    return { tone: "ai", label: t.aiOperating };
  if (profile.state === "running")
    return { tone: "idle-run", label: `${t.running} · ${t.controllerIdle}` };
  return { tone: "stopped", label: t.stopped };
}

const PILL_TONE: Record<MonitorTone, { badge: string; dot: string }> = {
  error: {
    badge: "bg-[var(--vt-status-error-bg)] text-destructive",
    dot: "bg-destructive",
  },
  offline: {
    badge: "bg-[var(--vt-status-idle-bg)] text-muted-foreground",
    dot: "border border-[var(--vt-status-idle)] bg-transparent",
  },
  stopping: {
    badge: "bg-[var(--vt-status-idle-bg)] text-muted-foreground",
    dot: "animate-pulse bg-[var(--vt-status-idle)]",
  },
  starting: {
    badge: "bg-primary/10 text-primary",
    dot: "animate-pulse bg-primary",
  },
  human: {
    badge: "bg-[var(--vt-status-warn-bg)] text-[var(--vt-status-warn)]",
    dot: "bg-[var(--vt-status-warn)]",
  },
  ai: {
    badge: "bg-primary/10 text-primary",
    dot: "bg-primary",
  },
  "idle-run": {
    badge: "bg-[var(--vt-status-idle-bg)] text-muted-foreground",
    dot: "bg-[var(--vt-status-idle)]",
  },
  stopped: {
    badge: "bg-[var(--vt-status-idle-bg)] text-muted-foreground",
    dot: "border border-[var(--vt-status-idle)] bg-transparent",
  },
};

const PLACEHOLDER_TONE: Record<MonitorTone, string> = {
  error: "bg-[var(--vt-status-error-bg)] text-destructive",
  offline: "bg-[var(--vt-status-idle-bg)] text-muted-foreground",
  stopping: "bg-[var(--vt-status-idle-bg)] text-muted-foreground",
  starting: "bg-primary/10 text-primary",
  human: "bg-[var(--vt-status-warn-bg)] text-[var(--vt-status-warn)]",
  ai: "bg-primary/10 text-primary",
  "idle-run": "bg-[var(--vt-status-idle-bg)] text-muted-foreground",
  stopped: "bg-[var(--vt-status-idle-bg)] text-muted-foreground",
};

function MonitorStatusPill({
  t,
  profile,
  pending,
}: {
  t: Messages;
  profile: Pick<BrowserProfile, "state" | "controller" | "lease">;
  pending?: PendingState;
}) {
  const { tone, label } = monitorStatus(t, profile, pending);
  const classes = PILL_TONE[tone];
  return (
    <Badge
      variant="outline"
      className={cn(
        "h-5 shrink-0 gap-1.5 border-transparent px-1.5 text-[11px] leading-4 font-medium",
        classes.badge,
      )}
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", classes.dot)}
      />
      <span className="truncate">{label}</span>
    </Badge>
  );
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

/**
 * Reuse the previous profile object for every row whose shallow
 * fields are unchanged so untouched rows neither re-render nor jump.
 */
function mergeProfiles(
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

function statusRank(
  profile: Pick<BrowserProfile, "state">,
  pending?: PendingState,
): number {
  if (profile.state === "failed") return 0;
  if (profile.state === "unknown") return 1;
  if (
    profile.state === "starting" ||
    pending === "starting" ||
    pending === "stopping"
  )
    return 2;
  if (profile.state === "running") return 3;
  return 4;
}

function formatRuntime(t: Messages, seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return t.secondsShort(s);
  const m = Math.floor(s / 60);
  if (m < 60) return t.minutesShort(m);
  return t.hoursShort((s / 3600).toFixed(1));
}

function TagRow({ tags }: { tags: string[] }) {
  const shown = tags.slice(0, 3);
  const extra = tags.length - shown.length;
  return (
    <div
      className="flex min-w-0 items-center gap-1 overflow-hidden"
      title={tags.length ? tags.join(", ") : undefined}
    >
      {shown.map((tag) => (
        <TagPill key={tag} label={tag} />
      ))}
      {extra > 0 && <TagPill label={`+${extra}`} />}
    </div>
  );
}

/**
 * On-demand thumbnail: a hidden preload swaps in only after load
 * (shownSrc) so a frame never flashes back to the placeholder, and
 * one error retries once before staying on the placeholder.
 */
function MonitorThumb({
  adapter,
  profile,
  t,
  pending,
  open,
  visible,
  bumpAt,
}: {
  adapter: BrowserAdapter;
  profile: BrowserProfile;
  t: Messages;
  pending?: PendingState;
  open: boolean;
  visible: boolean;
  bumpAt?: number;
}) {
  const running = profile.state === "running";
  const [cycle, setCycle] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [shownSrc, setShownSrc] = useState<string | null>(null);
  const prevOpenRef = useRef(false);
  const lastBumpRef = useRef<number | undefined>(undefined);
  const lastFetchRef = useRef(0);

  const request = useCallback(() => {
    lastFetchRef.current = Date.now();
    setAttempt(0);
    setCycle((value) => value + 1);
  }, []);

  // Entering the viewport while running earns one frame, at most
  // once per THUMB_MIN_INTERVAL_MS — never a standing poll.
  useEffect(() => {
    if (!visible || !running) return;
    if (Date.now() - lastFetchRef.current < THUMB_MIN_INTERVAL_MS) return;
    if (cycle === 0) request();
  }, [visible, running, cycle, request]);

  useEffect(() => {
    if (open && !prevOpenRef.current) request();
    prevOpenRef.current = open;
  }, [open, request]);

  useVisiblePolling(
    () => request(),
    THUMB_MIN_INTERVAL_MS,
    open && running && visible,
  );

  useEffect(() => {
    if (bumpAt == null) return;
    if (lastBumpRef.current === bumpAt) return;
    lastBumpRef.current = bumpAt;
    if (visible && running) request();
  }, [bumpAt, visible, running, request]);

  const src =
    cycle > 0 && attempt < 2
      ? adapter.screenshotUrl(profile.id, cycle * 2 + attempt)
      : null;
  const { tone, label } = monitorStatus(t, profile, pending);
  const extraMeta = [
    profile.timezone,
    profile.language,
    profile.screen ? screenLabel(profile.screen) : null,
    platformLabel(profile.platform),
  ]
    .filter(Boolean)
    .join(" · ");

  const preload =
    src && src !== shownSrc ? (
      <img
        src={src}
        alt=""
        aria-hidden
        className={
          open
            ? "absolute inset-0 h-full w-full opacity-0"
            : "hidden"
        }
        onLoad={() => setShownSrc(src)}
        onError={() => setAttempt((value) => value + 1)}
      />
    ) : null;

  return (
    <>
      {!open && preload}
      {open && (
        <div
          className="border-t border-border/60 bg-muted/20 px-3 py-3"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex flex-wrap items-start gap-3">
            <div className="relative aspect-[16/10] w-full max-w-xs shrink-0 overflow-hidden rounded-lg border border-border/60">
              <div
                aria-hidden
                className={cn(
                  "absolute inset-0 flex flex-col items-center justify-center gap-2",
                  PLACEHOLDER_TONE[tone],
                )}
              >
                <Monitor className="size-4" />
                <span className="px-2 text-center text-xs leading-4 font-medium">
                  {label}
                </span>
              </div>
              {shownSrc && (
                <img
                  src={shownSrc}
                  alt={profile.displayName}
                  className={cn(
                    "absolute inset-0 h-full w-full animate-in object-cover object-top fade-in duration-300",
                    !running && "opacity-55 grayscale",
                  )}
                />
              )}
              {shownSrc && !running && (
                <span aria-hidden className="absolute inset-0 bg-muted/25" />
              )}
              {preload}
            </div>
            <p className="min-w-0 flex-1 font-mono text-xs leading-5 text-muted-foreground">
              {extraMeta || "—"}
            </p>
          </div>
        </div>
      )}
    </>
  );
}

function MonitorRow({
  adapter,
  profile: p,
  t,
  canOperate,
  selected,
  pending,
  rowError,
  bumpAt,
  runtimeSeconds,
  busyAction,
  onOpen,
  onToggleSelected,
  onRetry,
  onStart,
  onStop,
  onWatch,
  onTakeover,
  moreMenu,
}: {
  adapter: BrowserAdapter;
  profile: BrowserProfile;
  t: Messages;
  canOperate: boolean;
  selected: boolean;
  pending?: PendingState;
  rowError?: string;
  bumpAt?: number;
  runtimeSeconds: number | null;
  busyAction?: string;
  onOpen: (profile: BrowserProfile) => void;
  onToggleSelected: (id: string) => void;
  onRetry: () => void;
  onStart: () => void;
  onStop: () => void;
  onWatch: () => void;
  onTakeover: () => void;
  moreMenu: ReactNode;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [visible, setVisible] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [line1] = browserMeta(t, p);
  const engine = engineLabel(p.engine);
  const platform = platformLabel(p.platform);
  const running = p.state === "running";
  const busy = Boolean(busyAction);

  useEffect(() => {
    const node = rowRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(
    () => () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    },
    [],
  );

  const onPreviewEnter = () => {
    if (previewOpen) return;
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => setPreviewOpen(true), 600);
  };
  const onPreviewLeave = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const metaParts: ReactNode[] = [];
  if (platform) metaParts.push(<span key="platform">{platform}</span>);
  if (runtimeSeconds != null) {
    metaParts.push(
      <span key="runtime" title={t.runningFor}>
        {formatRuntime(t, runtimeSeconds)}
      </span>,
    );
  }
  metaParts.push(
    <span key="tz" className="truncate">
      {p.timezone} · {p.language}
    </span>,
  );

  return (
    <div
      ref={rowRef}
      className="border-b border-border/60 last:border-b-0"
    >
      <div
        role="button"
        tabIndex={0}
        className={cn(
          "flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 transition-colors hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none sm:min-h-14",
          selected && "bg-primary/5",
        )}
        onClick={() => onOpen(p)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen(p);
          }
        }}
      >
        {canOperate && (
          <span
            className="flex shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <Checkbox
              aria-label={p.displayName}
              checked={selected}
              onCheckedChange={() => onToggleSelected(p.id)}
            />
          </span>
        )}
        <MonitorStatusPill t={t} profile={p} pending={pending} />
        <div className="flex min-w-0 flex-1 basis-44 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className="min-w-0 truncate text-sm leading-5 font-semibold tracking-tight"
              title={p.displayName}
            >
              {p.displayName}
            </span>
            <ResidentPill t={t} profile={p} />
            {p.tags.length > 0 && (
              <span className="hidden min-w-0 sm:inline-flex">
                <TagRow tags={p.tags} />
              </span>
            )}
          </div>
          <span
            className="truncate font-mono text-[11px] leading-4 text-muted-foreground md:hidden"
            title={line1}
          >
            {line1}
          </span>
        </div>
        <div className="hidden min-w-0 flex-col gap-0.5 font-mono text-xs leading-4 text-muted-foreground tabular-nums md:flex">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate" title={line1}>
              {line1}
            </span>
            {engine && (
              <Badge
                variant="outline"
                className="h-4 shrink-0 border-border/80 px-1 font-mono text-[10px] leading-none font-normal text-muted-foreground"
              >
                {engine}
              </Badge>
            )}
          </div>
          <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
            {metaParts.map((part, i) => (
              <Fragment key={i}>
                {i > 0 && <span aria-hidden>·</span>}
                {part}
              </Fragment>
            ))}
          </div>
        </div>
        <div
          className="ml-auto flex shrink-0 items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t.preview}
            title={t.preview}
            aria-expanded={previewOpen}
            className="text-muted-foreground"
            onMouseEnter={onPreviewEnter}
            onMouseLeave={onPreviewLeave}
            onClick={() => setPreviewOpen((value) => !value)}
          >
            {previewOpen ? <ChevronUp /> : <ChevronDown />}
          </Button>
          {running ? (
            <>
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                aria-label={t.watch}
                title={t.watch}
                disabled={busy}
                onClick={onWatch}
              >
                {busyAction === "watch" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Eye />
                )}
              </Button>
              {canOperate && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t.takeover}
                  title={t.takeover}
                  disabled={busy}
                  onClick={onTakeover}
                >
                  {busyAction === "takeover" ? (
                    <Loader2 className="animate-spin" />
                  ) : (
                    <Hand />
                  )}
                </Button>
              )}
              {canOperate && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t.stop}
                  title={t.stop}
                  disabled={busy || Boolean(pending)}
                  className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  onClick={onStop}
                >
                  {pending === "stopping" || busyAction === "stop" ? (
                    <Loader2 className="animate-spin" />
                  ) : (
                    <Square />
                  )}
                </Button>
              )}
            </>
          ) : (
            (p.state === "stopped" || p.state === "failed") &&
            canOperate && (
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                aria-label={t.start}
                title={t.start}
                disabled={busy || Boolean(pending)}
                onClick={onStart}
              >
                {pending === "starting" || busyAction === "start" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Play />
                )}
              </Button>
            )
          )}
          {moreMenu}
        </div>
      </div>
      {rowError && (
        <div className="flex flex-wrap items-center gap-2 border-t border-destructive/20 bg-destructive/5 px-3 py-2">
          <p className="min-w-0 flex-1 text-[13px] text-destructive">
            {rowError}
          </p>
          <Button type="button" size="xs" variant="outline" onClick={onRetry}>
            {t.retry}
          </Button>
        </div>
      )}
      <MonitorThumb
        adapter={adapter}
        profile={p}
        t={t}
        pending={pending}
        open={previewOpen}
        visible={visible}
        bumpAt={bumpAt}
      />
    </div>
  );
}

/**
 * Last loaded list, kept per adapter so returning from a detail
 * page (which unmounts the list in some hosts) paints instantly
 * with the same data / search / filter / scroll, then refreshes
 * silently — no skeleton flash on the way back. Short TTL bounds
 * staleness (and how long a signed-out session's rows can linger).
 */
interface ListCache {
  profiles: BrowserProfile[];
  totalSize: number | null;
  nextToken: string | null;
  query: string;
  filter: Filter;
  scrollY: number;
  savedAt: number;
}
const listCache = new WeakMap<BrowserAdapter, ListCache>();
const LIST_CACHE_TTL_MS = 120_000;

/**
 * Drop the cached list for an adapter. Hosts call this on sign-out
 * (and on a 401 that ends the session) so a different account signing
 * in on the same tab never flashes the previous account's rows from
 * the 120s return cache.
 */
export function clearBrowserListCache(adapter: BrowserAdapter): void {
  listCache.delete(adapter);
}

function readListCache(adapter: BrowserAdapter): ListCache | null {
  const cached = listCache.get(adapter);
  if (!cached || Date.now() - cached.savedAt > LIST_CACHE_TTL_MS)
    return null;
  return cached;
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
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  canOperate?: boolean;
  toast?: ToastFn;
  onOpen: (profile: BrowserProfile) => void;
  /** Host-owned create dialog; omit to use the built-in one. */
  onCreate?: () => void;
  onProfilesChange?: (profiles: BrowserProfile[]) => void;
  /** Load failures (e.g. 401 → host signs out). */
  onLoadError?: (error: unknown) => void;
  /** Bump to force a reload (e.g. after host-side create). */
  reloadKey?: number;
  pollMs?: number;
  /** Pause background polling when this view is hidden. */
  active?: boolean;
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const [restored] = useState(() => readListCache(adapter));
  const [profiles, setProfiles] = useState<BrowserProfile[]>(
    () => restored?.profiles ?? [],
  );
  const [query, setQuery] = useState(() => restored?.query ?? "");
  const [filter, setFilter] = useState<Filter>(
    () => restored?.filter ?? "all",
  );
  const [creating, setCreating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<BrowserProfile | null>(
    null,
  );
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  // List rows may carry no controller; detail does. Filled on demand
  // for running browsers when the AI/human filter is active.
  const [controllers, setControllers] = useState<Record<string, string>>({});
  const [snapshotsFor, setSnapshotsFor] = useState<BrowserProfile | null>(
    null,
  );
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [batchBusy, setBatchBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(() => restored !== null);
  const [totalSize, setTotalSize] = useState<number | null>(
    () => restored?.totalSize ?? null,
  );
  const [nextToken, setNextToken] = useState<string | null>(
    () => restored?.nextToken ?? null,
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

  // Keep the return-trip cache current; scroll is tracked live so
  // an unmount (opening a detail page) loses nothing.
  useEffect(() => {
    if (!loaded) return;
    listCache.set(adapter, {
      profiles,
      totalSize,
      nextToken,
      query,
      filter,
      scrollY: listCache.get(adapter)?.scrollY ?? window.scrollY,
      savedAt: Date.now(),
    });
  }, [adapter, loaded, profiles, totalSize, nextToken, query, filter]);

  useEffect(() => {
    const onScroll = () => {
      const cached = listCache.get(adapter);
      if (cached) cached.scrollY = window.scrollY;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [adapter]);

  useEffect(() => {
    if (restored && restored.scrollY > 0) {
      const y = restored.scrollY;
      requestAnimationFrame(() => window.scrollTo(0, y));
    }
    // Mount only: later scrolls belong to the user.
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

  // Track session-observed runtime per profile as a fallback;
  // cleared when it leaves running. Rows whose adapter supplies
  // startedAt (the sync contract field) render from that instead —
  // this map only covers adapters/rows without it.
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

  // One-shot thumbnail refresh trigger when a profile's state changes.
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

  // Events drive list sync first; merges never trigger a full load().
  // The event contract is browser-shared's ConsoleEvent, consumed via
  // useAccountEvents (a no-op for adapters without subscribeEvents —
  // the open-source downgrade keeps the fallback poll below).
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

  // Server-side search/state/pagination when the edition supports
  // it. Stopped/failed are client-side over the q results because a
  // single-state API cannot express them.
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

  // Version of the currently displayed result set, for the fallback
  // poll's conditional request. Reset by every non-poll load (first
  // load, filter/query change, host-forced reload): a version is
  // only meaningful for the exact view it was issued for.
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
          // Nothing changed server-side: keep rows, scroll, and
          // controller cache exactly as they are.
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
        setError(e instanceof Error ? e.message : t.loadFailed);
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
    if (filter !== "ai" && filter !== "human") return;
    const runningIds = profiles
      .filter((p) => p.state === "running" && p.controller === "unknown")
      .map((p) => p.id)
      .filter((id) => !(id in controllers));
    if (!runningIds.length) return;
    let cancelled = false;
    const entries: Array<readonly [string, string]> = [];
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
  }, [filter, profiles, controllers, adapter]);

  // Slow silent fallback poll (default 120s), paused while the tab is
  // hidden with one immediate refresh when it becomes visible again.
  // Poll loads carry the displayed set's version (knownVersion):
  // adapters with version support answer notModified and the rows
  // stay untouched; the rest just return the full page as before.
  // Paginated (partial) views are not polled, as before.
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
      setError(e instanceof Error ? e.message : t.loadFailed);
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
      await load();
      if (done) toast?.(done, "success");
    } catch (e) {
      const message = e instanceof Error ? e.message : t.actionFailed;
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
      const message =
        e instanceof Error && e.message ? e.message : t.rowActionFailed;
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
      const message =
        e instanceof Error && e.message ? e.message : t.rowActionFailed;
      setRowErrors((prev) => ({ ...prev, [id]: message }));
    }
  };

  const runBatch = async (action: "start" | "stop", ids: string[]) => {
    setBatchBusy(action);
    setError("");
    try {
      const { results } = await adapter.batch(action, ids);
      clearBrowserListCache(adapter);
      await load();
      const failed = results.filter((r) => !r.ok);
      if (failed.length) {
        toast?.(failed[0]!.error ?? t.actionFailed, "error");
        if (!toast) setError(failed[0]!.error ?? t.actionFailed);
      } else {
        setSelected(new Set());
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : t.actionFailed;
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
      await load();
      const failed = results.filter((r) => !r.ok);
      // Keep failures (e.g. still running) selected, drop the rest.
      setSelected(new Set(failed.map((r) => r.id)));
      if (failed.length) {
        const message = failed.map((r) => r.error ?? r.id).join("; ");
        if (toast) toast(message, "error");
        else setError(message);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : t.actionFailed;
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

  const controllerOf = (p: BrowserProfile) =>
    p.controller !== "unknown" ? p.controller : controllers[p.id];

  const sorted = profiles
    .map((profile, index) => ({
      profile,
      index,
      rank: statusRank(profile, pendingState[profile.id]),
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.profile);

  const needle = query.trim().toLowerCase();
  const shown = sorted.filter((p) => {
    const stateOk =
      filter === "all" ||
      (filter === "running"
        ? p.state === "running"
        : filter === "ai"
          ? p.state === "running" && controllerOf(p) === "automation"
          : filter === "human"
            ? p.state === "running" && controllerOf(p) === "human"
            : filter === "failed"
              ? p.state === "failed"
              : p.state === "stopped");
    if (!stateOk) return false;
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

  const running = profiles.filter((p) => p.state === "running").length;
  const starting = profiles.filter((p) => p.state === "starting").length;
  const stopped = profiles.filter(
    (p) => p.state === "stopped" || p.state === "failed",
  ).length;
  const failedCount = profiles.filter((p) => p.state === "failed").length;
  const isEmpty =
    loaded && !profiles.length && !error && !query.trim() && filter === "all";
  const openCreate = () => (onCreate ? onCreate() : setCreating(true));
  const allShownSelected =
    shown.length > 0 && shown.every((p) => selected.has(p.id));
  const someShownSelected =
    !allShownSelected && shown.some((p) => selected.has(p.id));
  const toggleAllShown = (checked: boolean | "indeterminate") =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const p of shown) {
        if (checked === true) next.add(p.id);
        else next.delete(p.id);
      }
      return next;
    });
  const selectAllCheckbox = () => (
    <Checkbox
      aria-label={t.selectAll}
      checked={
        allShownSelected ? true : someShownSelected ? "indeterminate" : false
      }
      onCheckedChange={toggleAllShown}
    />
  );

  const moreMenu = (p: BrowserProfile) => (
    <span onClick={(e) => e.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t.more}
            disabled={Boolean(busy[p.id])}
            className="-mr-1.5 shrink-0 text-muted-foreground max-md:size-10"
          >
            <MoreVertical />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => onOpen(p)}>
            <Monitor /> {t.detail}
          </DropdownMenuItem>
          {canOperate && (
            <DropdownMenuItem
              onClick={() =>
                void act(p, "clone", () => adapter.clone(p.id), t.cloned)
              }
            >
              <Copy /> {t.clone}
            </DropdownMenuItem>
          )}
          {canOperate && caps.resident && (
            <DropdownMenuItem
              onClick={() =>
                void act(p, "resident", () =>
                  adapter.update(p.id, { resident: !p.resident }),
                )
              }
            >
              {p.resident ? <PinOff /> : <Pin />}{" "}
              {p.resident ? t.unmarkResident : t.markResident}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => setSnapshotsFor(p)}>
            <Camera /> {t.snapshots}
          </DropdownMenuItem>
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

  if (isEmpty) {
    return (
      <section>
        <Empty className="py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Monitor />
            </EmptyMedia>
            <EmptyTitle className="text-2xl">{t.empty}</EmptyTitle>
            <EmptyDescription>{t.emptyHint}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="max-w-3xl">
            <ol className="grid w-full gap-3 text-left sm:grid-cols-3">
              {t.emptySteps.map(([title, body], i) => (
                <li
                  key={title}
                  className="rounded-xl border border-border bg-card p-4"
                >
                  <span className="mb-2 flex size-6 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
                    {i + 1}
                  </span>
                  <p className="font-semibold">{title}</p>
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                    {body}
                  </p>
                </li>
              ))}
            </ol>
            {canOperate && (
              <Button
                type="button"
                size="lg"
                className="mt-2 h-11 px-6"
                onClick={openCreate}
              >
                <Plus /> {t.newBrowser}
              </Button>
            )}
          </EmptyContent>
        </Empty>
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
      </section>
    );
  }

  return (
    <section>
      <PageHeader
        title={t.browsers}
        sub={
          <>
            <p
              className="mt-1 flex items-center gap-2 text-[13px] text-muted-foreground"
              aria-live="polite"
            >
              {loaded ? (
                <span>
                  {t.summary(totalSize ?? profiles.length, running, starting)}{" "}
                  · {stopped} {t.stopped}
                </span>
              ) : (
                <Skeleton className="h-4 w-56" aria-hidden />
              )}
            </p>
            {usage && (
              <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                {t.profileCount}{" "}
                {usage.profileLimit != null
                  ? t.quotaOf(String(usage.profileCount), String(usage.profileLimit))
                  : usage.profileCount}
                {" · "}
                {t.concurrentLabel}{" "}
                {usage.concurrentLimit != null
                  ? t.quotaOf(String(usage.runningCount), String(usage.concurrentLimit))
                  : usage.runningCount}
                {" · "}
                {t.activeHours}{" "}
                {usage.activeHoursLimit != null
                  ? t.quotaOf(
                      usage.activeHours.toFixed(usage.activeHours % 1 ? 2 : 0),
                      String(usage.activeHoursLimit),
                    )
                  : usage.activeHours.toFixed(usage.activeHours % 1 ? 2 : 0)}
              </p>
            )}
          </>
        }
      >
        {canOperate && (
          <Button type="button" onClick={openCreate}>
            <Plus /> <span className="hidden sm:inline">{t.newBrowser}</span>
            <span className="sm:hidden">{t.create}</span>
          </Button>
        )}
      </PageHeader>

      {/*
        Toolbar: search, state filter, then select-all on the right —
        one row, all controls h-8. Batch actions appear only in the
        selection bar once rows are checked. On mobile the search
        takes the full row, the filter scrolls sideways (faded edge),
        and select-all is desktop-only — mobile selection starts from
        the per-row checkboxes.
      */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <InputGroup className="w-full shrink-0 sm:w-60 lg:w-72">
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
        <div className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] sm:flex-none sm:[mask-image:none] [&::-webkit-scrollbar]:hidden">
          <Tabs
            value={filter}
            onValueChange={(value) => setFilter(value as Filter)}
            className="gap-0"
          >
            <TabsList aria-label={t.browsers} className="h-8">
              {(
                [
                  ["all", t.all],
                  ["running", t.running],
                  ["ai", t.ai],
                  ["human", t.human],
                  ["failed", t.failed],
                  ["stopped", t.stopped],
                ] as const
              ).map(([key, label]) => (
                <TabsTrigger
                  key={key}
                  value={key}
                  className="gap-1 px-2.5 text-[13px]"
                >
                  {label}
                  {key === "failed" && failedCount > 0 && (
                    <span className="font-mono text-destructive">
                      {failedCount}
                    </span>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {canOperate && shown.length > 0 && (
            <label className="hidden cursor-pointer items-center gap-2 px-1.5 text-[13px] text-muted-foreground select-none hover:text-foreground sm:flex">
              {selectAllCheckbox()}
              <span>{t.selectAll}</span>
            </label>
          )}
        </div>
      </div>

      {canOperate && selected.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
          <span className="text-[13px] font-medium">
            {t.selectedCount(selected.size)}
          </span>
          <span aria-hidden className="mx-1 h-4 w-px bg-border" />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={batchBusy !== null}
            onClick={() => void runBatch("start", [...selected])}
          >
            {batchBusy === "start" ? (
              <Loader2 className="animate-spin" />
            ) : (
              <Play />
            )}
            {batchBusy === "start" ? t.startingLabel : t.startSelected}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
            disabled={batchBusy !== null}
            onClick={() => void runBatch("stop", [...selected])}
          >
            {batchBusy === "stop" ? (
              <Loader2 className="animate-spin" />
            ) : (
              <Square />
            )}
            {batchBusy === "stop" ? t.stopping : t.stopSelected}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            disabled={batchBusy !== null}
            onClick={() => setConfirmBatchDelete(true)}
          >
            {batchBusy === "delete" ? (
              <Loader2 className="animate-spin" />
            ) : (
              <Trash2 />
            )}
            {batchBusy === "delete" ? t.deleting : t.deleteSelected}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ml-auto text-muted-foreground hover:text-foreground"
            disabled={batchBusy !== null}
            onClick={() => setSelected(new Set())}
          >
            {t.clearSelection}
          </Button>
        </div>
      )}

      {!canOperate && loaded && profiles.length > 0 && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[13px] text-muted-foreground">
          <Info className="size-4 shrink-0" aria-hidden />
          <span>{t.viewOnlyNotice}</span>
        </div>
      )}

      {error && (
        <div className="mb-4">
          <ErrorRetry message={error} retryLabel={t.retry} onRetry={load} />
        </div>
      )}
      {!loaded && showSkeleton && !error && (
        <Card className="gap-0 overflow-hidden rounded-xl p-0" aria-hidden>
          {Array.from({ length: 6 }, (_, i) => (
            <div
              key={i}
              className="flex min-h-14 items-center gap-3 border-b border-border/60 px-3 py-2.5 last:border-b-0"
            >
              {canOperate && (
                <Skeleton className="size-4 shrink-0 rounded-[4px]" />
              )}
              <Skeleton className="h-5 w-16 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-1">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-3 w-24 md:hidden" />
              </div>
              <Skeleton className="hidden h-8 w-44 shrink-0 md:block" />
              <Skeleton className="ml-auto h-7 w-24 shrink-0 rounded-lg" />
            </div>
          ))}
        </Card>
      )}
      {loaded && !shown.length && !error && (
        <Card className="items-center px-6 py-10 text-center">
          <p className="text-base font-semibold">{t.noMatch}</p>
          <Button
            type="button"
            variant="outline"
            className="mt-4"
            onClick={() => {
              setQuery("");
              setFilter("all");
            }}
          >
            {t.resetFilters}
          </Button>
        </Card>
      )}

      {loaded && shown.length > 0 && (
        <Card className="gap-0 overflow-hidden rounded-xl p-0">
          {shown.map((p) => {
            const serverStarted = p.startedAt ? Date.parse(p.startedAt) : NaN;
            const startedAt = Number.isNaN(serverStarted)
              ? startedAtRef.current.get(p.id)
              : serverStarted;
            const runtimeSeconds =
              startedAt != null ? Math.max(0, (now - startedAt) / 1000) : null;
            return (
              <MonitorRow
                key={p.id}
                adapter={adapter}
                profile={p}
                t={t}
                canOperate={canOperate}
                selected={selected.has(p.id)}
                pending={pendingState[p.id]}
                rowError={rowErrors[p.id]}
                bumpAt={bumpAt[p.id]}
                runtimeSeconds={runtimeSeconds}
                busyAction={busy[p.id]}
                onOpen={onOpen}
                onToggleSelected={toggleSelected}
                onRetry={() => lastActionRef.current[p.id]?.()}
                onStart={() => void startRow(p.id)}
                onStop={() => void stopRow(p.id)}
                onWatch={() =>
                  void act(p, "watch", () =>
                    openRemoteWindow(adapter, p.id, "watch"),
                  )
                }
                onTakeover={() =>
                  void act(
                    p,
                    "takeover",
                    () => openRemoteWindow(adapter, p.id, "control"),
                    t.controlAcquired,
                  )
                }
                moreMenu={moreMenu(p)}
              />
            );
          })}
        </Card>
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
    </section>
  );
}
