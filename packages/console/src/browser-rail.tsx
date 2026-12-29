/**
 * Collapsible left browser rail for the detail page (@veltab/console):
 * lets operators search, filter, switch density (list / card), pin,
 * and jump directly between browsers without leaving focus mode.
 */
import { Button } from "@veltab/ui/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@veltab/ui/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@veltab/ui/components/ui/tooltip";
import { cn } from "@veltab/ui/lib/utils";
import {
  ExternalLink,
  Globe,
  House,
  LayoutGrid,
  Pin,
  Rows3,
  Search,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserAdapter, BrowserProfile } from "./adapter";
import { errorReason } from "./api-error";
import {
  mergeProfiles,
  profileMatchesFilter,
  sortProfiles,
  type Filter,
} from "./browser-list";
import {
  FALLBACK_POLL_INTERVAL_MS,
  useAccountEvents,
  useVisiblePolling,
} from "./browser-shared";
import { messages, type Locale, type Messages } from "./i18n/index";
import { useUpgradeGate } from "./upgrade-gate";

type RailView = "list" | "card";

const RAIL_VIEW_STORAGE_KEY = "veltab.detailRail.view";
const MAX_RAIL_PAGES = 5;
const RAIL_PAGE_SIZE = 200;

function readRailView(): RailView {
  if (typeof window === "undefined") return "list";
  try {
    const stored = window.localStorage.getItem(RAIL_VIEW_STORAGE_KEY);
    if (stored === "list" || stored === "card") return stored;
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  return "list";
}

function formatRuntime(t: Messages, seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return t.secondsShort(s);
  const m = Math.floor(s / 60);
  if (m < 60) return t.minutesShort(m);
  return t.hoursShort((s / 3600).toFixed(1));
}

function railMetaText(
  t: Messages,
  p: BrowserProfile,
  now: number,
): string | null {
  const running = p.state === "running";
  let controllerText: string | null = null;
  if (running) {
    if (p.controller === "automation") controllerText = t.aiOperating;
    else if (p.controller === "human")
      controllerText = p.lease?.holder
        ? t.humanTakingOver(p.lease.holder)
        : t.humanTakeover;
    else if (p.controller === "idle") controllerText = t.controllerIdle;
  }

  let exitOrBackend: string | null = null;
  if (p.region) exitOrBackend = p.region;
  else if (p.proxyHost) exitOrBackend = p.proxyHost;
  else if (p.hasProxy === false) exitOrBackend = t.direct;

  let runtimeText: string | null = null;
  if (running && p.startedAt) {
    const startedMs = Date.parse(p.startedAt);
    if (!Number.isNaN(startedMs)) {
      runtimeText = formatRuntime(t, Math.max(0, (now - startedMs) / 1000));
    }
  }

  const parts = [controllerText, exitOrBackend, runtimeText].filter(
    Boolean,
  ) as string[];
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function BrowserRail({
  adapter,
  locale,
  currentId,
  onSelect,
  onClose,
  reloadKey = 0,
  detailUrlFor,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  currentId: string;
  onSelect: (id: string) => void;
  onClose?: () => void;
  reloadKey?: number;
  /** Builds a profile's detail URL for the open-in-new-tab
   * action on each rail entry, when the host routes details. */
  detailUrlFor?: (profileId: string) => string;
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [view, setView] = useState<RailView>(readRailView);
  const [now, setNow] = useState(() => Date.now());
  const [shotTick] = useState(() => Date.now());
  const [shotErrors, setShotErrors] = useState<Record<string, boolean>>({});
  const [pinBusy, setPinBusy] = useState<Record<string, boolean>>({});
  const [residentBusy, setResidentBusy] = useState<Record<string, boolean>>(
    {},
  );
  const openUpgrade = useUpgradeGate();
  const profilesRef = useRef<BrowserProfile[]>(profiles);
  profilesRef.current = profiles;
  const loadSeqRef = useRef(0);

  const listVersionRef = useRef<string | undefined>(undefined);

  const loadAll = useCallback(
    async (opts?: { poll?: boolean }) => {
      const seq = ++loadSeqRef.current;
      // The fallback poll asks conditionally with the version of
      // the set it already holds (the version is computed over
      // the whole filtered set, so page 1 speaks for every page):
      // a notModified answer keeps the collected rows and costs
      // one small request instead of a full multi-page refetch.
      // Any explicit reload drops the version and refetches in
      // full.
      const knownVersion = opts?.poll ? listVersionRef.current : undefined;
      if (!opts?.poll) listVersionRef.current = undefined;
      const collected: BrowserProfile[] = [];
      let pageToken: string | undefined = undefined;
      try {
        for (let page = 0; page < MAX_RAIL_PAGES; page += 1) {
          const res = await adapter.list({
            pageSize: RAIL_PAGE_SIZE,
            ...(pageToken ? { pageToken } : {}),
            ...(page === 0 && knownVersion ? { knownVersion } : {}),
          });
          if (seq !== loadSeqRef.current) return;
          if (page === 0) {
            if (res.version) listVersionRef.current = res.version;
            if (res.notModified) return;
          }
          collected.push(...res.profiles);
          if (!res.nextPageToken) break;
          pageToken = res.nextPageToken;
        }
        if (seq !== loadSeqRef.current) return;
        setProfiles((prev) => {
          const next = mergeProfiles(prev, collected);
          profilesRef.current = next;
          return next;
        });
      } catch {
        // Keep any previously loaded rows; fallback poll / events retry.
      } finally {
        if (seq === loadSeqRef.current) setLoaded(true);
      }
    },
    [adapter],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll, reloadKey]);

  useAccountEvents(adapter, (event) => {
    if (event.type === "node-failover" || event.type === "node-status") {
      void loadAll();
      return;
    }
    if (event.type === "profile-changed") {
      // Payload-free invalidation: refetch the rail's inventory.
      void loadAll();
      return;
    }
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
    } else {
      const prev = profilesRef.current;
      const next = prev.filter((p) => p.id !== event.profileId);
      if (next.length === prev.length) return;
      profilesRef.current = next;
      setProfiles(next);
    }
  });

  useVisiblePolling(
    () => void loadAll({ poll: true }),
    FALLBACK_POLL_INTERVAL_MS,
  );

  useVisiblePolling(
    () => setNow(Date.now()),
    30_000,
    profiles.some((p) => p.state === "running"),
  );

  const changeView = (next: RailView) => {
    setView(next);
    try {
      window.localStorage.setItem(RAIL_VIEW_STORAGE_KEY, next);
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
  };

  const togglePin = async (profile: BrowserProfile) => {
    if (pinBusy[profile.id]) return;
    const prevPinned = Boolean(profile.pinned);
    const nextPinned = !prevPinned;
    setPinBusy((prev) => ({ ...prev, [profile.id]: true }));
    setProfiles((prev) => {
      const next = prev.map((p) =>
        p.id === profile.id ? { ...p, pinned: nextPinned } : p,
      );
      profilesRef.current = next;
      return next;
    });
    try {
      await adapter.update(profile.id, { pinned: nextPinned });
    } catch {
      setProfiles((prev) => {
        const reverted = prev.map((p) =>
          p.id === profile.id ? { ...p, pinned: prevPinned } : p,
        );
        profilesRef.current = reverted;
        return reverted;
      });
    } finally {
      setPinBusy((prev) => {
        const next = { ...prev };
        delete next[profile.id];
        return next;
      });
    }
  };

  const toggleResident = async (profile: BrowserProfile) => {
    if (residentBusy[profile.id]) return;
    const prevResident = Boolean(profile.resident);
    const nextResident = !prevResident;
    setResidentBusy((prev) => ({ ...prev, [profile.id]: true }));
    setProfiles((prev) => {
      const next = prev.map((p) =>
        p.id === profile.id ? { ...p, resident: nextResident } : p,
      );
      profilesRef.current = next;
      return next;
    });
    try {
      await adapter.update(profile.id, { resident: nextResident });
    } catch (e) {
      setProfiles((prev) => {
        const reverted = prev.map((p) =>
          p.id === profile.id ? { ...p, resident: prevResident } : p,
        );
        profilesRef.current = reverted;
        return reverted;
      });
      // Same plan gate as the browser list: running out of
      // resident slots routes to the upgrade dialog instead of
      // failing quietly.
      const reason = errorReason(e);
      if (
        openUpgrade &&
        (reason === "RESIDENT_SLOTS_EXCEEDED" ||
          reason === "RESIDENT_SLOTS_EXHAUSTED")
      ) {
        openUpgrade("resident-slots");
      }
    } finally {
      setResidentBusy((prev) => {
        const next = { ...prev };
        delete next[profile.id];
        return next;
      });
    }
  };

  const selectItem = (id: string) => {
    onSelect(id);
    onClose?.();
  };

  /** Real anchor to the entry's detail URL: opens that profile
   * in a new tab without disturbing the one being viewed. */
  const newTabButton = (p: BrowserProfile) => {
    if (!detailUrlFor) return null;
    return (
      <span
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              asChild
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-foreground"
            >
              <a
                href={detailUrlFor(p.id)}
                target="_blank"
                rel="noreferrer"
                aria-label={t.openInNewTab}
              >
                <ExternalLink className="size-3.5" />
              </a>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t.openInNewTab}</TooltipContent>
        </Tooltip>
      </span>
    );
  };

  const counts: Record<Filter, number> = {
    all: profiles.length,
    running: profiles.filter((p) => p.state === "running").length,
    ai: profiles.filter(
      (p) => p.state === "running" && p.controller === "automation",
    ).length,
    human: profiles.filter(
      (p) => p.state === "running" && p.controller === "human",
    ).length,
    failed: profiles.filter(
      (p) => p.state === "failed" || p.state === "unknown",
    ).length,
    stopped: profiles.filter((p) => p.state === "stopped").length,
  };

  const statusOptions: readonly (readonly [Filter, string])[] = [
    ["all", `${t.all} (${counts.all})`],
    ["running", t.running],
    ["ai", t.aiOperating],
    ["human", t.humanTakeover],
    ["failed", t.abnormal],
  ];

  const sorted = sortProfiles(profiles);
  const needle = query.trim().toLowerCase();
  const shown = sorted.filter(
    (p) =>
      profileMatchesFilter(p, filter) &&
      (!needle || p.displayName.toLowerCase().includes(needle)),
  );

  const rowStatus = (
    p: BrowserProfile,
  ): { label: string; dot: string; text: string } => {
    if (p.state === "failed" || p.state === "unknown") {
      return {
        label: p.state === "failed" ? t.failed : t.stateUnknown,
        dot: "bg-destructive",
        text: "text-destructive",
      };
    }
    if (p.state === "starting") {
      return {
        label: t.starting,
        dot: "animate-pulse bg-brand",
        text: "text-brand",
      };
    }
    if (p.state !== "running") {
      return {
        label: t.stopped,
        dot: "bg-muted-foreground",
        text: "text-muted-foreground",
      };
    }
    if (p.controller === "human") {
      return {
        label: p.lease?.holder
          ? t.humanTakingOver(p.lease.holder)
          : t.humanControl,
        dot: "bg-warning",
        text: "text-warning",
      };
    }
    if (p.controller === "automation") {
      return {
        label: t.aiOperating,
        dot: "bg-brand",
        text: "text-brand",
      };
    }
    return {
      label: t.running,
      dot: "bg-success",
      text: "text-success",
    };
  };

  /**
   * Card-density corner cluster on the picture's top-right:
   * pin + resident state toggles, same rules as the browser
   * list cards (active = always visible, filled brand glyph;
   * inactive = hover reveal, always visible on small viewports).
   */
  const renderCardCorner = (p: BrowserProfile) => {
    const pinToggle = caps.pin ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="secondary"
            size="icon-xs"
            disabled={Boolean(pinBusy[p.id])}
            aria-label={p.pinned ? t.unpin : t.pinToTop}
            aria-pressed={Boolean(p.pinned)}
            className={cn(
              "shadow-sm transition-opacity duration-200",
              p.pinned
                ? "text-link opacity-100 hover:text-link"
                : "text-muted-foreground opacity-100 lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100",
            )}
            onClick={(e) => {
              e.stopPropagation();
              void togglePin(p);
            }}
          >
            <Pin className={cn(p.pinned && "fill-current")} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{p.pinned ? t.unpin : t.pinToTop}</TooltipContent>
      </Tooltip>
    ) : p.pinned ? (
      <span
        title={t.pinToTop}
        aria-label={t.pinToTop}
        className="flex size-6 items-center justify-center rounded-md bg-secondary text-link shadow-sm"
      >
        <Pin className="size-3.5 fill-current" aria-hidden />
      </span>
    ) : null;
    const residentToggle = caps.resident ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="secondary"
            size="icon-xs"
            disabled={Boolean(residentBusy[p.id])}
            aria-label={t.resident}
            aria-pressed={Boolean(p.resident)}
            className={cn(
              "shadow-sm transition-opacity duration-200",
              p.resident
                ? "text-link opacity-100 hover:text-link"
                : "text-muted-foreground opacity-100 lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100",
            )}
            onClick={(e) => {
              e.stopPropagation();
              void toggleResident(p);
            }}
          >
            <House className={cn(p.resident && "fill-current")} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t.resident}</TooltipContent>
      </Tooltip>
    ) : p.resident ? (
      <span
        title={t.resident}
        aria-label={t.resident}
        className="flex size-6 items-center justify-center rounded-md bg-secondary text-link shadow-sm"
      >
        <House className="size-3.5 fill-current" aria-hidden />
      </span>
    ) : null;
    if (!pinToggle && !residentToggle) return null;
    return (
      <div
        className="absolute top-1.5 right-1.5 z-10 flex items-center gap-1"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {pinToggle}
        {residentToggle}
      </div>
    );
  };

  return (
    <nav aria-label={t.browsers} className="flex h-full min-h-0 flex-col gap-2">
      <div className="shrink-0">
        <InputGroup className="h-8 w-full rounded-md border-border bg-sidebar">
          <InputGroupAddon>
            <Search className="size-3.5" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.searchPlaceholder}
            aria-label={t.search}
            className="text-xs"
          />
        </InputGroup>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <Select value={filter} onValueChange={(value) => setFilter(value as Filter)}>
          <SelectTrigger
            aria-label={t.statusInfo}
            className="h-8 min-w-0 flex-1 rounded-md border-border bg-sidebar px-2 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {statusOptions.map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="inline-flex h-8 shrink-0 items-center gap-0.5 rounded-md border border-border bg-muted p-0.5">
          {(["list", "card"] as const).map((value) => {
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
                      "size-6 rounded-sm",
                      view === value
                        ? "bg-popover text-foreground shadow-sm hover:bg-popover"
                        : "text-muted-foreground",
                    )}
                    onClick={() => changeView(value)}
                  >
                    {value === "card" ? <LayoutGrid /> : <Rows3 />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        {onClose && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t.dismiss}
            className="shrink-0"
            onClick={onClose}
          >
            <X />
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
        {!loaded && profiles.length === 0 ? (
          <div className="space-y-2" aria-hidden>
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-lg" />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <p className="px-2 py-8 text-center text-xs text-muted-foreground">
            {t.railEmpty}
          </p>
        ) : view === "list" ? (
          <div className="flex flex-col gap-1.5">
            {shown.map((p) => {
              const isCurrent = p.id === currentId;
              const status = rowStatus(p);
              const failed = p.state === "failed" || p.state === "unknown";
              const human =
                p.state === "running" && p.controller === "human";
              return (
                <div
                  key={p.id}
                  role="button"
                  tabIndex={0}
                  aria-current={isCurrent ? "true" : undefined}
                  onClick={() => selectItem(p.id)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      selectItem(p.id);
                    }
                  }}
                  className={cn(
                    "group flex cursor-pointer flex-col gap-0.5 rounded-lg border bg-card px-2.5 py-2 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    isCurrent
                      ? "border-primary"
                      : failed
                        ? "border-destructive/50 hover:border-destructive"
                        : human
                          ? "border-warning/60 hover:border-warning"
                          : "border-border hover:border-input",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Globe
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <span
                      className="min-w-0 flex-1 truncate text-[13px] leading-[18px] font-medium"
                      title={p.displayName}
                    >
                      {p.displayName}
                    </span>
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        status.dot,
                      )}
                    />
                    {newTabButton(p)}
                  </div>
                  <div className="flex min-w-0 items-center gap-1 pl-5">
                    <span
                      className={cn(
                        "truncate text-[11px] leading-4",
                        status.text,
                      )}
                    >
                      {status.label}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {shown.map((p) => {
              const isCurrent = p.id === currentId;
              const running = p.state === "running";
              const shotUrl =
                running && !shotErrors[p.id]
                  ? adapter.screenshotUrl(p.id, shotTick)
                  : null;
              const status = rowStatus(p);
              return (
                <div
                  key={p.id}
                  role="button"
                  tabIndex={0}
                  aria-current={isCurrent ? "true" : undefined}
                  onClick={() => selectItem(p.id)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      selectItem(p.id);
                    }
                  }}
                  className={cn(
                    "group cursor-pointer overflow-hidden rounded-lg border bg-card p-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    isCurrent
                      ? "border-primary"
                      : "border-border hover:border-input",
                  )}
                >
                  <div className="relative aspect-video w-full overflow-hidden rounded-sm bg-muted">
                    {shotUrl ? (
                      <img
                        src={shotUrl}
                        alt={p.displayName}
                        className="h-full w-full object-contain"
                        onError={() =>
                          setShotErrors((prev) => ({ ...prev, [p.id]: true }))
                        }
                      />
                    ) : (
                      <span
                        className={cn(
                          "absolute inset-0 flex items-center justify-center px-2 text-center text-[11px] leading-tight",
                          p.state === "failed"
                            ? "text-destructive"
                            : "text-muted-foreground",
                        )}
                      >
                        {status.label}
                      </span>
                    )}
                    {renderCardCorner(p)}
                  </div>
                  <div className="mt-1.5 flex min-w-0 items-center gap-1.5 px-0.5">
                    <span
                      className="min-w-0 flex-1 truncate text-xs font-medium"
                      title={p.displayName}
                    >
                      {p.displayName}
                    </span>
                    <span
                      aria-hidden
                      className={cn("size-1.5 shrink-0 rounded-full", status.dot)}
                    />
                    {newTabButton(p)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </nav>
  );
}
