/**
 * Browser list page (@veltab/console): header summary, search,
 * five-state filter, grid/list toggle (remembered as veltab-view),
 * multi-select batch bar, cards with lazy live thumbnails, row
 * actions, delete confirmation, empty states, skeleton, error
 * retry, and optional server search + pagination. All data flows
 * through the BrowserAdapter; edition differences are capabilities.
 */
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import { Card } from "@veltab/ui/components/ui/card";
import { Checkbox } from "@veltab/ui/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
  Play,
  Plus,
  Search,
  Square,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  BrowserAdapter,
  BrowserProfile,
  UsageSummary,
} from "./adapter";
import {
  browserMeta,
  ErrorRetry,
  openRemoteWindow,
  StatusPill,
} from "./browser-shared";
import { ConfirmDialog } from "./confirm-dialog";
import { CreateBrowserDialog } from "./create-browser-dialog";
import { messages, type Locale } from "./i18n/index";
import { PageHeader } from "./page-header";
import { SnapshotsDialog } from "./snapshots-dialog";
import type { ToastFn } from "./toast";

type Filter = "all" | "running" | "ai" | "human" | "stopped";

/** Full-bleed card screenshot, fetched only when scrolled into view. */
function LazyThumb({
  adapter,
  profile,
  badge,
}: {
  adapter: BrowserAdapter;
  profile: BrowserProfile;
  badge: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [tick, setTick] = useState(0);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);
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
  // Live screenshot while the card is on screen.
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => setTick((v) => v + 1), 15000);
    return () => clearInterval(timer);
  }, [visible]);
  const src = visible && !failed ? adapter.screenshotUrl(profile.id, tick) : null;
  return (
    <div ref={ref} className="relative aspect-video bg-muted">
      {src ? (
        <img
          src={src}
          alt={profile.displayName}
          loading="lazy"
          className="h-full w-full object-cover object-top"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="flex h-full items-center justify-center">
          <Monitor className="size-8 text-muted-foreground/50" />
        </div>
      )}
      <span className="absolute top-2.5 left-2.5">{badge}</span>
    </div>
  );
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
  pollMs = 15000,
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
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [view, setView] = useState<"grid" | "list">(() =>
    typeof localStorage !== "undefined" &&
    localStorage.getItem("veltab-view") === "list"
      ? "list"
      : "grid",
  );
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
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
  const [batchBusy, setBatchBusy] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [totalSize, setTotalSize] = useState<number | null>(null);
  const [nextToken, setNextToken] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [usage, setUsage] = useState<UsageSummary | null>(null);

  useEffect(() => {
    localStorage.setItem("veltab-view", view);
  }, [view]);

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
    try {
      const result = await fetchPage();
      setProfiles(result.profiles);
      setTotalSize(result.totalSize ?? result.profiles.length);
      setNextToken(result.nextPageToken ?? null);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : t.loadFailed);
      onLoadError?.(e);
    } finally {
      setLoaded(true);
    }
  }, [fetchPage, t, onLoadError]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, query, reloadKey]);

  useEffect(() => {
    if (filter !== "ai" && filter !== "human") return;
    const runningIds = profiles
      .filter(
        (p) =>
          p.state === "running" &&
          (p.controller === "unknown" || !controllers[p.id]),
      )
      .map((p) => p.id)
      .filter((id) => !(id in controllers));
    if (!runningIds.length) return;
    let cancelled = false;
    void Promise.all(
      runningIds.map(async (id) => {
        try {
          const detail = await adapter.get(id);
          return [id, detail.controller] as const;
        } catch {
          return [id, "unknown"] as const;
        }
      }),
    ).then((entries) => {
      if (!cancelled)
        setControllers((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    });
    return () => {
      cancelled = true;
    };
  }, [filter, profiles, controllers, adapter]);

  useEffect(() => {
    if (!pollMs) return;
    const timer = setInterval(() => {
      if (!nextToken) void load();
    }, pollMs);
    return () => clearInterval(timer);
  }, [load, nextToken, pollMs]);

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
    setBatchBusy(true);
    setError("");
    try {
      const { results } = await adapter.batch(action, ids);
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
      setBatchBusy(false);
    }
  };

  const batchDelete = async () => {
    setBatchBusy(true);
    try {
      const { results } = await adapter.batch("delete", [...selected]);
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
      setBatchBusy(false);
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
            className="max-md:size-10"
          >
            <MoreVertical />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canOperate && (
            <DropdownMenuItem
              onClick={() =>
                void act(p, "clone", () => adapter.clone(p.id), t.cloned)
              }
            >
              <Copy /> {t.clone}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => setSnapshotsFor(p)}>
            <Camera /> {t.snapshots}
          </DropdownMenuItem>
          {canOperate && (
            <DropdownMenuItem
              variant="destructive"
              disabled={p.state === "running"}
              onClick={() => setConfirmDelete(p)}
            >
              <Trash2 /> {t.delete}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );

  const actions = (p: BrowserProfile) => {
    const busyAction = busy[p.id];
    return (
      <div
        className="flex flex-wrap items-center gap-2"
        onClick={(e) => e.stopPropagation()}
      >
        {p.state === "running" ? (
          <>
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
              <Eye /> {t.watch}
            </Button>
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
                <Hand /> {t.takeover}
              </Button>
            )}
            {canOperate && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="ml-auto max-md:ml-0"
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
                variant="outline"
                size="sm"
                disabled={Boolean(busyAction) || p.state === "starting"}
                onClick={() =>
                  void act(p, "start", () => adapter.start(p.id))
                }
              >
                {busyAction === "start" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Play />
                )}
                {busyAction === "start" ? t.startingLabel : t.start}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpen(p)}
            >
              {t.detail}
            </Button>
            {canOperate && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="ml-auto max-md:ml-0"
                disabled={Boolean(busyAction) || p.state === "starting"}
                onClick={() => setConfirmDelete(p)}
              >
                {busyAction === "delete" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Trash2 />
                )}
                {busyAction === "delete" ? t.deleting : t.delete}
              </Button>
            )}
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
            <p className="mt-1 text-[13px] text-muted-foreground" aria-live="polite">
              {t.summary(totalSize ?? profiles.length, running, starting)} ·{" "}
              {stopped} {t.stopped}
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

      <div className="mb-4 flex flex-wrap items-center gap-2.5">
        <InputGroup className="w-full sm:w-96">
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
        <span className="hidden flex-1 md:block" />
        <div
          className="flex flex-wrap rounded-lg border border-border p-0.5"
          role="group"
          aria-label={t.browsers}
        >
          {(
            [
              ["all", t.all],
              ["running", t.running],
              ["ai", t.ai],
              ["human", t.human],
              ["stopped", t.stopped],
            ] as const
          ).map(([key, label]) => (
            <Button
              key={key}
              type="button"
              size="sm"
              variant={filter === key ? "default" : "ghost"}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
            </Button>
          ))}
        </div>
        <div
          className="ml-auto hidden rounded-lg border border-border p-0.5 md:flex"
          role="group"
          aria-label={view === "grid" ? t.list : t.grid}
        >
          <Button
            type="button"
            size="icon-sm"
            variant={view === "grid" ? "default" : "ghost"}
            aria-pressed={view === "grid"}
            aria-label={t.grid}
            onClick={() => setView("grid")}
          >
            <LayoutGrid />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant={view === "list" ? "default" : "ghost"}
            aria-pressed={view === "list"}
            aria-label={t.list}
            onClick={() => setView("list")}
          >
            <List />
          </Button>
        </div>
      </div>

      {canOperate && (selected.size > 0 || running > 0) && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              aria-label={t.selectAll}
              checked={allShownSelected}
              onCheckedChange={(checked) =>
                setSelected((prev) => {
                  const next = new Set(prev);
                  for (const p of shown) {
                    if (checked === true) next.add(p.id);
                    else next.delete(p.id);
                  }
                  return next;
                })
              }
            />
            {t.selectAll}
          </label>
          {selected.size > 0 && (
            <>
              <span className="text-xs text-muted-foreground">
                {t.selectedCount(selected.size)}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={batchBusy}
                onClick={() => void runBatch("start", [...selected])}
              >
                <Play /> {t.startSelected}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={batchBusy}
                onClick={() => void runBatch("stop", [...selected])}
              >
                <Square /> {t.stopSelected}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={batchBusy}
                onClick={() => setConfirmBatchDelete(true)}
              >
                <Trash2 /> {t.deleteSelected}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={batchBusy}
                onClick={() => setSelected(new Set())}
              >
                {t.clearSelection}
              </Button>
            </>
          )}
          <span className="flex-1" />
          {running > 0 && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={batchBusy}
              onClick={() => void runBatch("stop")}
            >
              <Square /> {t.stopAll}
            </Button>
          )}
        </div>
      )}

      {error && (
        <div className="mb-4">
          <ErrorRetry message={error} retryLabel={t.retry} onRetry={load} />
        </div>
      )}
      {!loaded && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-hidden>
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-64 w-full rounded-xl" />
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
            const showThumb = p.state === "running";
            return (
              <Card
                key={p.id}
                className={cn(
                  "cursor-pointer gap-0 overflow-hidden p-0 transition-colors hover:border-primary/50",
                  p.state === "running" &&
                    "border-l-2 border-l-[var(--vt-status-running)]",
                )}
                onClick={() => onOpen(p)}
              >
                {showThumb && (
                  <LazyThumb
                    adapter={adapter}
                    profile={p}
                    badge={<StatusPill t={t} profile={p} />}
                  />
                )}
                <div className="flex flex-1 flex-col p-4">
                  <div className="mb-3 flex items-center gap-2">
                    {canOperate && (
                      <span onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          aria-label={p.displayName}
                          checked={selected.has(p.id)}
                          onCheckedChange={() => toggleSelected(p.id)}
                        />
                      </span>
                    )}
                    <h2 className="min-w-0 flex-1 truncate font-mono text-[15px] font-semibold">
                      {p.displayName}
                    </h2>
                    {p.seed != null && p.seed !== "" && (
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        #{p.seed}
                      </span>
                    )}
                    {!showThumb && <StatusPill t={t} profile={p} />}
                    {moreMenu(p)}
                  </div>
                  <div className="mb-4 space-y-1.5">
                    <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                      <Network className="size-3.5 shrink-0" />
                      <span className="truncate font-mono">{line1}</span>
                    </p>
                    <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                      <Monitor className="size-3.5 shrink-0" />
                      <span className="truncate font-mono">{line2}</span>
                    </p>
                    {p.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {p.tags.map((tag) => (
                          <Badge
                            key={tag}
                            variant="secondary"
                            className="px-1.5 py-0 text-[11px]"
                          >
                            {tag}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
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
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label={t.selectAll}
                      checked={allShownSelected}
                      onCheckedChange={(checked) =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          for (const p of shown) {
                            if (checked === true) next.add(p.id);
                            else next.delete(p.id);
                          }
                          return next;
                        })
                      }
                    />
                  </TableHead>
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
                    className="cursor-pointer"
                    onClick={() => onOpen(p)}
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
                    <TableCell>
                      <span className="flex items-center gap-2">
                        <span className="font-mono font-semibold">
                          {p.displayName}
                        </span>
                        {p.seed != null && p.seed !== "" && (
                          <span className="font-mono text-xs text-muted-foreground">
                            #{p.seed}
                          </span>
                        )}
                      </span>
                      {p.tags.length > 0 && (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {p.tags.map((tag) => (
                            <Badge
                              key={tag}
                              variant="secondary"
                              className="px-1.5 py-0 text-[11px]"
                            >
                              {tag}
                            </Badge>
                          ))}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusPill t={t} profile={p} />
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {p.timezone} · {p.language}
                      <span className="block">{line2}</span>
                    </TableCell>
                    <TableCell className="max-w-52 truncate font-mono text-xs text-muted-foreground">
                      {line1}
                    </TableCell>
                    <TableCell className="text-right">{actions(p)}</TableCell>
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
        busy={batchBusy}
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
