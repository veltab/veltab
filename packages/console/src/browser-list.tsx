/**
 * Browser list page (@veltab/console): header summary, search,
 * five-state filter, grid/list toggle (remembered as veltab-view),
 * select-all + batch bar, equal-height cards with a 16/10
 * thumbnail frame in every state (live screenshot while running,
 * dimmed last frame or quiet placeholder otherwise), one primary
 * action per state, delete only in the overflow menu, delayed
 * isomorphic skeleton, stale-while-revalidate return cache, error
 * retry, and optional server search + pagination. All data flows
 * through the BrowserAdapter; edition differences are capabilities.
 */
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@veltab/ui/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@veltab/ui/components/ui/tabs";
import { cn } from "@veltab/ui/lib/utils";
import {
  Camera,
  Copy,
  Eye,
  Hand,
  LayoutGrid,
  List,
  Loader2,
  Monitor,
  MoreVertical,
  Network,
  Pin,
  PinOff,
  Play,
  Plus,
  Search,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BrowserAdapter,
  BrowserProfile,
  UsageSummary,
} from "./adapter";
import {
  browserMeta,
  ErrorRetry,
  openRemoteWindow,
  ResidentPill,
  statusLabel,
  StatusPill,
  TagPill,
  useVisiblePolling,
} from "./browser-shared";
import { ConfirmDialog } from "./confirm-dialog";
import { CreateBrowserDialog } from "./create-browser-dialog";
import { messages, type Locale, type Messages } from "./i18n/index";
import { PageHeader } from "./page-header";
import { SnapshotsDialog } from "./snapshots-dialog";
import type { ToastFn } from "./toast";

type Filter = "all" | "running" | "ai" | "human" | "stopped";

/**
 * Card thumbnail, same 16/10 frame in every state so cards stay
 * equal height and nothing jumps when a browser starts or stops.
 * Running browsers show the live screenshot (lazy, refreshed every
 * 15s while on screen, one retry on failure). Stopped / failed
 * browsers try the last screenshot and show it dimmed; when there
 * is none, a quiet placeholder (small icon + status) fills the
 * frame instead of a lone glyph in a blank field.
 */
function BrowserThumb({
  adapter,
  profile,
  t,
}: {
  adapter: BrowserAdapter;
  profile: BrowserProfile;
  t: Messages;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [tick, setTick] = useState(0);
  const [visible, setVisible] = useState(false);
  const [failures, setFailures] = useState(0);
  const [shownSrc, setShownSrc] = useState<string | null>(null);
  const running = profile.state === "running";
  const starting = profile.state === "starting";

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // A state change (start/stop) earns a fresh attempt: the live
  // frame after start, the historical frame after stop. The last
  // shown frame stays up meanwhile (dimmed once stopped), so the
  // thumbnail never blanks between states or 15s refreshes.
  useEffect(() => {
    setFailures(0);
  }, [profile.id, profile.state]);
  useEffect(() => {
    setShownSrc(null);
  }, [profile.id]);
  // Each refresh cycle gets its own first try + one retry.
  useEffect(() => {
    setFailures(0);
  }, [tick]);

  // Live screenshot while the card is on screen: every 15s, paused
  // while the tab is hidden, one immediate refresh when it returns.
  useVisiblePolling(() => setTick((v) => v + 1), 15000, visible && running);

  // failures doubles as the retry cache-buster: 0 = first try,
  // 1 = the single retry, 2 = give up and keep the placeholder.
  const src =
    visible && failures < 2
      ? adapter.screenshotUrl(profile.id, tick * 2 + failures)
      : null;

  return (
    <div
      ref={ref}
      className="relative aspect-[16/10] w-full shrink-0 overflow-hidden border-b border-border/60 bg-muted/50"
    >
      <div
        aria-hidden
        className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted-foreground"
        style={{
          backgroundImage:
            "radial-gradient(circle, var(--border) 1px, transparent 1px)",
          backgroundSize: "14px 14px",
        }}
      >
        <span className="flex size-9 items-center justify-center rounded-full border border-border/80 bg-background/70">
          {starting ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Monitor className="size-4" />
          )}
        </span>
        <span
          className={cn(
            "text-xs leading-4 font-medium",
            profile.state === "failed" && "text-destructive",
          )}
        >
          {statusLabel(t, profile)}
        </span>
      </div>
      {shownSrc && (
        <img
          src={shownSrc}
          alt={profile.displayName}
          className={cn(
            "absolute inset-0 h-full w-full animate-in object-cover object-top fade-in duration-300",
            !running && !starting && "opacity-55 grayscale",
          )}
        />
      )}
      {shownSrc && !running && !starting && (
        <span aria-hidden className="absolute inset-0 bg-muted/25" />
      )}
      {/* Next frame preloads invisibly, then swaps in — the
          visible frame never flashes back to the placeholder. */}
      {src && src !== shownSrc && (
        <img
          src={src}
          alt=""
          aria-hidden
          loading="lazy"
          className="absolute inset-0 h-full w-full opacity-0"
          onLoad={() => setShownSrc(src)}
          onError={() => setFailures((v) => v + 1)}
        />
      )}
    </div>
  );
}

/** Tag row capped to one line; the empty row keeps cards equal. */
function TagRow({ tags }: { tags: string[] }) {
  const shown = tags.slice(0, 3);
  const extra = tags.length - shown.length;
  return (
    <div
      className="flex h-5 items-center gap-1 overflow-hidden"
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
  pollMs = 30000,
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
  const [view, setView] = useState<"grid" | "list">(() =>
    typeof localStorage !== "undefined" &&
    localStorage.getItem("veltab-view") === "list"
      ? "list"
      : "grid",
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
  // Skeleton only after 200ms so fast loads never flash it; a
  // refresh over existing data shows just a small spinner (after
  // 300ms) in the summary line instead of blanking the grid.
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const loadedRef = useRef(restored !== null);
  const loadSeqRef = useRef(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [usage, setUsage] = useState<UsageSummary | null>(null);

  useEffect(() => {
    localStorage.setItem("veltab-view", view);
  }, [view]);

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

  // Server-side search/state/pagination when the edition supports
  // it. Stopped also covers failed, which a single-state API cannot
  // express, so that filter stays client-side over the q results.
  const fetchPage = useCallback(
    async (token?: string) => {
      if (!caps.serverSearch && !caps.pagination) return adapter.list();
      return adapter.list({
        query: query.trim() || undefined,
        state:
          filter === "running" || filter === "ai" || filter === "human"
            ? "running"
            : undefined,
        pageToken: token,
        pageSize: 200,
      });
    },
    [adapter, caps.serverSearch, caps.pagination, query, filter],
  );

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    // Refresh over existing data: local spinner only, and only if
    // the request is actually slow — polls stay invisible.
    const spinner = loadedRef.current
      ? setTimeout(() => setRefreshing(true), 300)
      : null;
    try {
      const result = await fetchPage();
      if (seq !== loadSeqRef.current) return;
      setProfiles(result.profiles);
      setTotalSize(result.totalSize ?? result.profiles.length);
      setNextToken(result.nextPageToken ?? null);
      setControllers({});
      setError("");
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setError(e instanceof Error ? e.message : t.loadFailed);
      onLoadError?.(e);
    } finally {
      if (spinner) clearTimeout(spinner);
      if (seq === loadSeqRef.current) {
        setRefreshing(false);
        loadedRef.current = true;
        setLoaded(true);
      }
    }
  }, [fetchPage, t, onLoadError]);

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

  // Full-list poll (default 30s), paused while the tab is hidden
  // with one immediate refresh when it becomes visible again. A
  // paginated (partial) view is not polled, as before.
  useVisiblePolling(
    () => {
      if (!nextToken) void load();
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

  const act = async (
    profile: BrowserProfile,
    action: string,
    fn: () => Promise<unknown>,
    done?: string,
  ) => {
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

  const runBatch = async (action: "start" | "stop", ids?: string[]) => {
    setBatchBusy(ids ? action : "stopAll");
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

  const needle = query.trim().toLowerCase();
  const shown = profiles.filter((p) => {
    const stateOk =
      filter === "all" ||
      (filter === "running"
        ? p.state === "running"
        : filter === "ai"
          ? p.state === "running" && controllerOf(p) === "automation"
          : filter === "human"
            ? p.state === "running" && controllerOf(p) === "human"
            : p.state === "stopped" || p.state === "failed");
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

  /**
   * One primary action per state (接管 / 启动, solid), secondary
   * actions outline/ghost, 停止 quiet until hover, and 删除 only
   * in the overflow menu — no candy-pink buttons on the card.
   */
  const actions = (p: BrowserProfile, align: "start" | "end" = "start") => {
    const busyAction = busy[p.id];
    const starting = p.state === "starting";
    return (
      <div
        className={cn(
          "flex min-h-7 flex-wrap items-center gap-2",
          align === "end" && "justify-end",
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {p.state === "running" ? (
          <>
            {canOperate && (
              <Button
                type="button"
                size="sm"
                disabled={Boolean(busyAction)}
                onClick={() =>
                  void act(
                    p,
                    "takeover",
                    () => openRemoteWindow(adapter, p.id, "control"),
                    t.controlAcquired,
                  )
                }
              >
                {busyAction === "takeover" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Hand />
                )}
                {t.takeover}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={Boolean(busyAction)}
              onClick={() =>
                void act(p, "watch", () =>
                  openRemoteWindow(adapter, p.id, "watch"),
                )
              }
            >
              {busyAction === "watch" ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Eye />
              )}
              {t.watch}
            </Button>
            {canOperate && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ml-auto text-muted-foreground hover:bg-destructive/10 hover:text-destructive max-md:ml-0"
                disabled={Boolean(busyAction)}
                onClick={() =>
                  void act(p, "stop", () => adapter.stop(p.id))
                }
              >
                {busyAction === "stop" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Square />
                )}
                {busyAction === "stop" ? t.stopping : t.stop}
              </Button>
            )}
          </>
        ) : (
          <>
            {canOperate && (
              <Button
                type="button"
                size="sm"
                disabled={Boolean(busyAction) || starting}
                onClick={() =>
                  void act(p, "start", () => adapter.start(p.id))
                }
              >
                {busyAction === "start" || starting ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Play />
                )}
                {busyAction === "start" || starting
                  ? t.startingLabel
                  : t.start}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => onOpen(p)}
            >
              {t.detail}
            </Button>
          </>
        )}
      </div>
    );
  };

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
              <Loader2
                aria-hidden={!refreshing}
                aria-label={refreshing ? t.loading : undefined}
                className={cn(
                  "size-3.5 shrink-0 animate-spin transition-opacity",
                  refreshing ? "opacity-100" : "opacity-0",
                )}
              />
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
        Toolbar: search, state filter, then select-all / stop-all /
        view toggle on the right — one row, all controls h-8. The
        segmented controls are Tabs (muted track, raised selected
        chip) instead of solid-primary buttons. On mobile the
        search takes the full row, the filter scrolls sideways
        (faded edge), and select-all is desktop-only — an
        unlabeled checkbox alone read as a stray control; mobile
        selection starts from the per-card checkboxes.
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
                  ["stopped", t.stopped],
                ] as const
              ).map(([key, label]) => (
                <TabsTrigger
                  key={key}
                  value={key}
                  className="px-2.5 text-[13px]"
                >
                  {label}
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
          {canOperate && running > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={t.stopAll}
              title={t.stopAll}
              className="inline-flex text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              disabled={batchBusy !== null}
              onClick={() => void runBatch("stop")}
            >
              {batchBusy === "stopAll" ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Square />
              )}
              <span className="hidden sm:inline">
                {batchBusy === "stopAll" ? t.stopping : t.stopAll}
              </span>
            </Button>
          )}
          <Tabs
            value={view}
            onValueChange={(value) => setView(value as "grid" | "list")}
            className="gap-0"
          >
            <TabsList aria-label={view === "grid" ? t.list : t.grid} className="h-8">
              <TabsTrigger
                value="grid"
                aria-label={t.grid}
                title={t.grid}
                className="px-2"
              >
                <LayoutGrid className="size-4" />
              </TabsTrigger>
              <TabsTrigger
                value="list"
                aria-label={t.list}
                title={t.list}
                className="px-2"
              >
                <List className="size-4" />
              </TabsTrigger>
            </TabsList>
          </Tabs>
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

      {error && (
        <div className="mb-4">
          <ErrorRetry message={error} retryLabel={t.retry} onRetry={load} />
        </div>
      )}
      {!loaded && showSkeleton && view === "grid" && (
        <div
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
          aria-hidden
        >
          {Array.from({ length: 6 }, (_, i) => (
            <div
              key={i}
              className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10"
            >
              <Skeleton className="aspect-[16/10] w-full rounded-none" />
              <div className="flex flex-col gap-3 p-4">
                <div className="flex min-h-7 items-center gap-2">
                  <Skeleton className="size-4 shrink-0 rounded-[4px]" />
                  <Skeleton className="h-4 w-2/5" />
                  <Skeleton className="ml-auto h-5 w-14 shrink-0 rounded-full" />
                  <Skeleton className="size-7 shrink-0 rounded-lg" />
                </div>
                <div className="space-y-1">
                  <Skeleton className="h-5 w-3/4" />
                  <Skeleton className="h-5 w-1/2" />
                </div>
                <Skeleton className="h-5 w-20 rounded-full" />
                <div className="flex items-center gap-2 border-t border-border pt-3">
                  <Skeleton className="h-7 w-20 rounded-lg" />
                  <Skeleton className="h-7 w-16 rounded-lg" />
                  <Skeleton className="ml-auto h-7 w-16 rounded-lg" />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {!loaded && showSkeleton && view === "list" && (
        <div
          className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10"
          aria-hidden
        >
          {Array.from({ length: 6 }, (_, i) => (
            <div
              key={i}
              className="flex items-center gap-4 border-b border-border/60 px-4 py-3.5 last:border-b-0"
            >
              <Skeleton className="size-4 shrink-0 rounded-[4px]" />
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-5 w-16 shrink-0 rounded-full" />
              <Skeleton className="hidden h-4 w-48 md:block" />
              <Skeleton className="ml-auto h-7 w-36 shrink-0 rounded-lg" />
            </div>
          ))}
        </div>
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

      {loaded && shown.length > 0 && view === "grid" && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((p) => {
            const [line1, line2] = browserMeta(t, p);
            const isSelected = selected.has(p.id);
            return (
              <Card
                key={p.id}
                role="button"
                tabIndex={0}
                className={cn(
                  "h-full cursor-pointer gap-0 overflow-hidden p-0 transition-shadow hover:ring-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isSelected && "ring-2 ring-primary/60 hover:ring-primary/60",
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
                <BrowserThumb adapter={adapter} profile={p} t={t} />
                <div className="flex flex-1 flex-col gap-3 p-4">
                  <div className="flex min-h-7 items-center gap-2">
                    {canOperate && (
                      <span
                        className="flex shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Checkbox
                          aria-label={p.displayName}
                          checked={isSelected}
                          onCheckedChange={() => toggleSelected(p.id)}
                        />
                      </span>
                    )}
                    <h2
                      className="min-w-0 flex-1 truncate text-sm leading-5 font-semibold tracking-tight"
                      title={p.displayName}
                    >
                      {p.displayName}
                    </h2>
                    <StatusPill t={t} profile={p} />
                    <ResidentPill t={t} profile={p} />
                    {moreMenu(p)}
                  </div>
                  <div className="space-y-1">
                    <p className="flex h-5 items-center gap-2 text-muted-foreground">
                      <Network className="size-3.5 shrink-0 text-muted-foreground/70" />
                      <span
                        className="min-w-0 truncate font-mono text-xs leading-5"
                        title={line1}
                      >
                        {line1}
                      </span>
                    </p>
                    <p className="flex h-5 items-center gap-2 text-muted-foreground">
                      <Monitor className="size-3.5 shrink-0 text-muted-foreground/70" />
                      <span
                        className="min-w-0 truncate font-mono text-xs leading-5"
                        title={line2}
                      >
                        {line2}
                      </span>
                    </p>
                  </div>
                  <TagRow tags={p.tags} />
                  <div className="mt-auto border-t border-border pt-3">
                    {actions(p)}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {loaded && shown.length > 0 && view === "list" && (
        <Card className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                {canOperate && (
                  <TableHead className="w-10">{selectAllCheckbox()}</TableHead>
                )}
                <TableHead>{t.name}</TableHead>
                <TableHead>{t.statusInfo}</TableHead>
                <TableHead>
                  {t.timezone} / {t.language}
                </TableHead>
                <TableHead>{t.proxy}</TableHead>
                <TableHead className="text-right">{t.action}</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((p) => {
                const [line1, line2] = browserMeta(t, p);
                return (
                  <TableRow
                    key={p.id}
                    tabIndex={0}
                    className={cn(
                      "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected.has(p.id) && "bg-primary/5",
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
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          aria-label={p.displayName}
                          checked={selected.has(p.id)}
                          onCheckedChange={() => toggleSelected(p.id)}
                        />
                      </TableCell>
                    )}
                    <TableCell className="max-w-56">
                      <span
                        className="block truncate text-sm leading-5 font-semibold tracking-tight"
                        title={p.displayName}
                      >
                        {p.displayName}
                      </span>
                      {p.tags.length > 0 && (
                        <span className="mt-1 block">
                          <TagRow tags={p.tags} />
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <span className="flex items-center gap-1.5">
                        <StatusPill t={t} profile={p} />
                        <ResidentPill t={t} profile={p} />
                      </span>
                    </TableCell>
                    <TableCell className="font-mono text-xs leading-5 text-muted-foreground">
                      <span className="block truncate">
                        {p.timezone} · {p.language}
                      </span>
                      <span className="block truncate">{line2}</span>
                    </TableCell>
                    <TableCell
                      className="max-w-52 truncate font-mono text-xs leading-5 text-muted-foreground"
                      title={line1}
                    >
                      {line1}
                    </TableCell>
                    <TableCell>{actions(p, "end")}</TableCell>
                    <TableCell>{moreMenu(p)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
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
