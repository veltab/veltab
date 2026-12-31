import { Button } from "@veltab/ui/components/ui/button";
import { Checkbox } from "@veltab/ui/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@veltab/ui/components/ui/dropdown-menu";
import { Input } from "@veltab/ui/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@veltab/ui/components/ui/input-group";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@veltab/ui/components/ui/dialog";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@veltab/ui/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@veltab/ui/components/ui/tooltip";
import { cn } from "@veltab/ui/lib/utils";
import {
  Camera,
  Copy,
  ExternalLink,
  Eye,
  Globe,
  Hand,
  House,
  LayoutGrid,
  List as ListIcon,
  Loader2,
  MoreVertical,
  Network,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { Fragment, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type {
  BrowserAdapter,
  BrowserController,
  BrowserProfile,
  BrowserState,
  ProxyInfo,
  UsageSummary,
} from "./adapter";
import { apiErrorText, errorReason } from "./api-error";
import {
  browserMeta,
  ErrorRetry,
  FALLBACK_POLL_INTERVAL_MS,
  placementRegionLabel,
  QuotaStopNotice,
  screenLabel,
  setLiveIntent,
  STARTING_POLL_INTERVAL_MS,
  StatusPill,
  useAccountEvents,
  useVisiblePolling,
} from "./browser-shared";
import { CloneBrowserDialog } from "./clone-browser-dialog";
import { ConfirmDialog } from "./confirm-dialog";
import { CreateBrowserDialog } from "./create-browser-dialog";
import { messages, type Locale, type Messages } from "./i18n/index";
import { PageHeader } from "./page-header";
import { ProxyPicker, type ProxyPickerValue } from "./proxy-picker";
import { proxyInputFromUri } from "./proxy-selection";
import { QuotaHoursDialog, useQuotaBuyAction, useQuotaGate } from "./quota-gate";
import { isValidProxy } from "./proxy-uri";
import { SnapshotsDialog } from "./snapshots-dialog";
import { StartProgressBlock } from "./start-progress";
import { hasStartProgress } from "./start-progress-logic";
import type { ToastFn } from "./toast";
import { useUpgradeGate } from "./upgrade-gate";

export type Filter = "all" | "running" | "ai" | "human" | "failed" | "stopped";
type PendingState = "starting" | "stopping";
type ListView = "card" | "list";

/**
 * Frame-version poll cadence for card thumbnails: while a card is
 * visible, it asks the server for the profile's frame version
 * (a tiny JSON) at this interval and downloads a new frame only
 * when the version moved — the guest sidecar advances the version
 * only on real desktop changes, so an idle profile costs no image
 * transfers at all. (The pre-change design re-downloaded the full
 * frame on a blind 60s timer.)
 */
export const THUMB_VERSION_POLL_MS = 4_000;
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
      if (a.tags.length !== b.tags.length || a.tags.some((tag, i) => tag !== b.tags[i]))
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
      if (ac && bc && (ac.cdpEndpoint !== bc.cdpEndpoint || ac.mcpEndpoint !== bc.mcpEndpoint))
        return false;
    } else if (aRec[key] !== bRec[key]) {
      return false;
    }
  }
  return true;
}

export function mergeProfiles(prev: BrowserProfile[], next: BrowserProfile[]): BrowserProfile[] {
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
export function profilePill(p: BrowserProfile, controller: BrowserController): BrowserProfile {
  return controller === p.controller ? p : { ...p, controller };
}

export function profileMatchesFilter(p: BrowserProfile, filter: Filter): boolean {
  if (filter === "all") return true;
  if (filter === "running") return p.state === "running";
  if (filter === "ai") return p.state === "running" && p.controller === "automation";
  if (filter === "human") return p.state === "running" && p.controller === "human";
  if (filter === "failed") return p.state === "failed" || p.state === "unknown";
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
  const [frameVersion, setFrameVersion] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [shownSrc, setShownSrc] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastBumpRef = useRef<number | undefined>(undefined);
  const versionRef = useRef<string | null>(null);
  const checkingRef = useRef(false);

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

  /** Ask for the frame version; adopt (and so fetch) a new frame
   * only when it moved since the version this card already shows. */
  const checkVersion = useCallback(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    try {
      const version = await adapter.screenshotVersion(p.id);
      if (version && version !== versionRef.current) {
        versionRef.current = version;
        setAttempt(0);
        setFrameVersion(version);
      }
    } finally {
      checkingRef.current = false;
    }
  }, [adapter, p.id]);

  // Version poll while visible; useVisiblePolling also fires the
  // callback the moment the document becomes visible again.
  useVisiblePolling(() => void checkVersion(), THUMB_VERSION_POLL_MS, running && visible);

  // Entering the viewport checks at once, not on the next tick.
  useEffect(() => {
    if (visible && running) void checkVersion();
  }, [visible, running, checkVersion]);

  // Lifecycle bumps from the list (start/restart actions) re-check
  // immediately — the guest's version has moved by then
  // (boot-scoped on recreate, server-invalidated otherwise).
  useEffect(() => {
    if (bumpAt == null) return;
    if (lastBumpRef.current === bumpAt) return;
    lastBumpRef.current = bumpAt;
    if (visible && running) void checkVersion();
  }, [bumpAt, visible, running, checkVersion]);

  const thumbSrc =
    frameVersion && attempt < 2 ? adapter.screenshotThumbUrl(p.id, frameVersion) : null;
  const src = thumbSrc ? (attempt > 0 ? `${thumbSrc}&r=${attempt}` : thumbSrc) : null;

  const stopping = pending === "stopping";
  const starting = p.state === "starting" || pending === "starting";
  // A tracked start (cloud) shows stage + elapsed + estimate
  // instead of the bare label; anything else keeps the label.
  const showProgress = p.state === "starting" && hasStartProgress(p);
  let message: string | null = null;
  let error = false;
  if (p.state === "failed") {
    message = rowError || t.failed;
    error = true;
  } else if (p.state === "unknown") {
    message = t.stateUnknown;
  } else if (stopping) {
    message = t.stopping;
  } else if (starting) {
    message = showProgress ? null : t.startingLabel;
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
        onError={() => {
          // After the retry cap, forget the adopted version so
          // the next version poll re-adopts it and tries again.
          if (attempt + 1 >= 2) versionRef.current = null;
          setAttempt((value) => value + 1);
        }}
      />
    ) : null;

  return (
    <div ref={rootRef} className="relative h-full w-full overflow-hidden bg-muted">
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
      {showProgress && <StartProgressBlock t={t} profile={p} compact={compact} />}
      {showShot && shownSrc && (
        <img
          src={shownSrc}
          alt={p.displayName}
          className="absolute inset-0 h-full w-full animate-in object-contain fade-in duration-300"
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
            className="invisible col-start-1 row-start-1 min-w-0 overflow-hidden pr-5 pl-2 text-[14px] font-semibold whitespace-pre"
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
            className="col-start-1 row-start-1 h-7 min-w-0 px-2 text-[14px] font-semibold"
          />
        </span>
      </span>
    );
  }

  return (
    <span className="flex min-w-0 flex-1 items-center gap-1">
      <span
        className="min-w-0 truncate text-[14px] leading-5 font-semibold tracking-tight"
        title={p.displayName}
      >
        {p.displayName}
      </span>
      {p.pinned && !hidePinnedMark && (
        <span title={t.pinToTop} aria-label={t.pinToTop} className="inline-flex shrink-0 text-link">
          <Pin className="size-3.5 fill-current text-link" aria-hidden />
        </span>
      )}
      {canOperate && (
        <span className="hidden shrink-0 group-hover:inline-flex group-focus-within:inline-flex">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t.rename}
            title={t.rename}
            disabled={busy}
            className="text-muted-foreground"
            onClick={(e) => {
              e.stopPropagation();
              startEdit();
            }}
          >
            <Pencil />
          </Button>
        </span>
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
/**
 * Proxy editor for one browser, built on the shared ProxyPicker
 * (library / paste / direct) — the same control the create dialog
 * uses, so the list no longer limits users to a hand-typed URI.
 * The masked stored URI is never prefilled or resent: manual mode
 * starts empty, and leaving it empty keeps the current proxy.
 */
function ProxyEditorDialog({
  adapter,
  locale,
  t,
  profile,
  running,
  onClose,
  onSave,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  t: Messages;
  profile: BrowserProfile | null;
  running: boolean;
  onClose: () => void;
  onSave: (value: ProxyPickerValue) => Promise<void>;
}) {
  const [value, setValue] = useState<ProxyPickerValue>({
    kind: "manual",
    uri: "",
    saveToLibrary: false,
  });
  const [libraryProxies, setLibraryProxies] = useState<ProxyInfo[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!profile) return;
    setError("");
    setSaving(false);
    if (profile.proxyId) {
      setValue({ kind: "library", proxyId: profile.proxyId });
    } else {
      setValue({ kind: "manual", uri: "", saveToLibrary: false });
    }
    if (!adapter.listProxies) {
      setLibraryProxies([]);
      return;
    }
    let cancelled = false;
    adapter
      .listProxies()
      .then((rows) => {
        if (!cancelled) setLibraryProxies(rows);
      })
      .catch(() => {
        if (!cancelled) setLibraryProxies([]);
      });
    return () => {
      cancelled = true;
    };
  }, [profile, adapter]);

  if (!profile) return null;

  const changed =
    value.kind === "library"
      ? value.proxyId !== (profile.proxyId ?? null)
      : value.kind === "manual"
        ? value.uri.trim() !== ""
        : Boolean(profile.proxyId) || Boolean(profile.proxyUriMasked);
  const invalid =
    value.kind === "manual" &&
    value.uri.trim() !== "" &&
    !isValidProxy(value.uri.trim());
  const saveDisabled =
    saving || invalid || (value.kind === "library" && !value.proxyId);

  const submit = async () => {
    if (saving) return;
    if (!changed) {
      onClose();
      return;
    }
    if (invalid) {
      setError(t.proxyInvalid);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave(value);
      onClose();
    } catch (e) {
      setError(apiErrorText(e, t, t.actionFailed));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={profile !== null}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t.proxyOfName(profile.displayName)}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-2">
          <ProxyPicker
            adapter={adapter}
            locale={locale}
            value={value}
            onChange={(next) => {
              setValue(next);
              setError("");
            }}
            libraryProxies={libraryProxies}
            disabled={saving}
          />
          {value.kind === "manual" &&
            !profile.proxyId &&
            profile.proxyUriMasked && (
              <p className="text-[11px] text-muted-foreground">
                {t.proxyPickerCurrentMasked(profile.proxyUriMasked)}
              </p>
            )}
          {running && (
            <p className="text-[11px] text-muted-foreground">{t.proxyAppliesNextStart}</p>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            {t.cancel}
          </Button>
          <Button type="button" disabled={saveDisabled} onClick={() => void submit()}>
            {saving && <Loader2 className="animate-spin" />}
            {t.saveProxy}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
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
  if (!cached || Date.now() - cached.savedAt > LIST_CACHE_TTL_MS) return null;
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
  const quotaGate = useQuotaGate();
  const quotaBuyAction = useQuotaBuyAction();
  const [quotaDialogOpen, setQuotaDialogOpen] = useState(false);
  const [initial] = useState(() => ({
    list: readListCache(adapter),
    ui: readUiState(adapter),
  }));
  const [profiles, setProfiles] = useState<BrowserProfile[]>(() => initial.list?.profiles ?? []);
  const [query, setQuery] = useState(() => initial.ui?.query ?? "");
  const [filter, setFilter] = useState<Filter>(() => initial.ui?.filter ?? "all");
  const [typeFilter, setTypeFilter] = useState<"all" | "browser" | "phone">("all");
  const [view, setView] = useState<ListView>(readViewPreference);
  const [creating, setCreating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<BrowserProfile | null>(null);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [controllers, setControllers] = useState<Record<string, BrowserController>>({});
  const [snapshotsFor, setSnapshotsFor] = useState<BrowserProfile | null>(null);
  const [cloneSource, setCloneSource] = useState<BrowserProfile | null>(null);
  const [proxyFor, setProxyFor] = useState<BrowserProfile | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [batchBusy, setBatchBusy] = useState<string | null>(null);
  const [batchFailure, setBatchFailure] = useState<{
    count: number;
    details: string;
    action: "start" | "stop";
  } | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(() => initial.list !== null);
  const [totalSize, setTotalSize] = useState<number | null>(() => initial.list?.totalSize ?? null);
  const [nextToken, setNextToken] = useState<string | null>(() => initial.list?.nextToken ?? null);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const loadSeqRef = useRef(0);
  const reloadRef = useRef<() => void>(() => {});
  // The latest onLoadError, reached through a ref so `load` keeps
  // a stable identity even when the host passes an inline closure
  // (a new callback identity per render used to re-run the mount
  // effect and refire the full list on every render cycle).
  const onLoadErrorRef = useRef(onLoadError);
  onLoadErrorRef.current = onLoadError;
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [pendingState, setPendingState] = useState<Record<string, PendingState>>({});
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
      scrollY: ui?.scrollY ?? (typeof window !== "undefined" ? window.scrollY : 0),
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
      const kept = new Set([...prev].filter((id) => profiles.some((p) => p.id === id)));
      return kept.size === prev.size ? prev : kept;
    });
  }, [profiles]);

  useEffect(() => {
    if (selected.size === 0) setBatchFailure(null);
  }, [selected.size]);

  useEffect(() => {
    const map = startedAtRef.current;
    const runningIds = new Set(profiles.filter((p) => p.state === "running").map((p) => p.id));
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
    if (event.type === "node-failover" || event.type === "node-status") {
      reloadRef.current();
      return;
    }
    if (event.type === "profile-changed") {
      // Payload-free invalidation (a state flip written outside
      // a request path): the only correct answer is a refetch.
      reloadRef.current();
      return;
    }
    if (event.type === "profile-upsert") {
      const prev = profilesRef.current;
      const exists = prev.some((p) => p.id === event.profile.id);
      const next = exists
        ? mergeProfiles(
            prev,
            prev.map((p) => (p.id === event.profile.id ? event.profile : p)),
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
      setTotalSize((size) => (size == null ? size : Math.max(next.length, size - 1)));
    }
  });

  const fetchPage = useCallback(
    async (token?: string, knownVersion?: string) => {
      if (!caps.serverSearch && !caps.pagination)
        return adapter.list(knownVersion ? { knownVersion } : undefined);
      return adapter.list({
        query: query.trim() || undefined,
        state:
          filter === "running" || filter === "ai" || filter === "human" ? "running" : undefined,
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
        onLoadErrorRef.current?.(e);
      } finally {
        if (seq === loadSeqRef.current) setLoaded(true);
      }
    },
    [fetchPage, t],
  );
  reloadRef.current = () => void load();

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
      if (!cancelled) setControllers((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    });
    return () => {
      cancelled = true;
    };
  }, [loaded, profiles, controllers, adapter]);

  // While anything visible is starting, poll at the short
  // cadence with FULL loads: the list version is derived from
  // profile rows only, so a stage transition (which lives in the
  // runtime, not the row) would never invalidate a conditional
  // poll — the card's stage would sit frozen until the state
  // flip. Starts are bounded (seconds), so the full reads are
  // too. The moment nothing is starting, the conditional 120 s
  // poll resumes.
  const anyStarting =
    profiles.some((profile) => profile.state === "starting") ||
    Object.values(pendingState).some((state) => state === "starting");
  useVisiblePolling(
    () => {
      if (!nextToken) void load({ poll: true });
    },
    pollMs,
    Boolean(pollMs) && active && !anyStarting,
  );
  useVisiblePolling(
    () => {
      if (!nextToken) void load();
    },
    STARTING_POLL_INTERVAL_MS,
    Boolean(pollMs) && active && anyStarting,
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
        typeof window !== "undefined" ? window.scrollY : (uiStateCache.get(adapter)?.scrollY ?? 0),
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
        (reason === "RESIDENT_SLOTS_EXCEEDED" || reason === "RESIDENT_SLOTS_EXHAUSTED")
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
      if (reason === "ACTIVE_HOURS_EXCEEDED") {
        // Zero available hours: a dialog with the way forward
        // (quota gate), not a bare error string. Hosts without
        // the quota gate keep the legacy upgrade-gate flow.
        if (quotaGate) {
          setQuotaDialogOpen(true);
          return;
        }
        if (openUpgrade) {
          openUpgrade("active-hours");
          return;
        }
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

  /**
   * Apply a ProxyPicker value to one profile. The picker is one
   * exclusive choice, so switching modes first releases the old
   * source: a library pick binds (and unbinds any previous entry
   * server-side), a pasted URI unbinds any library entry before it
   * is stored, and Direct clears both. Paste + save-to-library
   * creates the entry and binds it instead of storing a raw URI.
   */
  const saveProxy = async (profile: BrowserProfile, value: ProxyPickerValue) => {
    clearRowError(profile.id);
    if (value.kind === "library") {
      if (value.proxyId && value.proxyId !== profile.proxyId) {
        await adapter.bindProxy?.(value.proxyId, profile.id);
      }
    } else if (value.kind === "manual") {
      const uri = value.uri.trim();
      if (uri) {
        if (value.saveToLibrary && adapter.createProxy && adapter.bindProxy) {
          const input = proxyInputFromUri(uri, profile.displayName);
          if (!input) throw new Error(t.proxyInvalid);
          const created = await adapter.createProxy(input);
          await adapter.bindProxy(created.id, profile.id);
        } else {
          if (profile.proxyId) {
            await adapter.unbindProxy?.(profile.proxyId, profile.id);
          }
          await adapter.update(profile.id, { proxyUri: uri });
        }
      }
      // Empty manual input keeps the stored proxy: the masked
      // value is never resent.
    } else {
      if (profile.proxyId) {
        await adapter.unbindProxy?.(profile.proxyId, profile.id);
      }
      if (profile.proxyUriMasked) {
        await adapter.update(profile.id, { proxyUri: null });
      }
    }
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
      setSelected((prev) => new Set([...prev].filter((id) => failedIds.has(id))));
      if (failed.length) {
        const details = failed
          .map((r) => {
            const name = profilesRef.current.find((p) => p.id === r.id)?.displayName ?? r.id;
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
    p.controller !== "unknown" ? p.controller : (controllers[p.id] ?? "unknown");

  const typeTabs = caps.instanceTypes === true;
  const phoneSelected = typeTabs && typeFilter === "phone";
  const sorted = sortProfiles(profiles);
  const needle = query.trim().toLowerCase();
  const shown = phoneSelected
    ? []
    : sorted.filter((p) => {
        const controller = controllerOf(p);
        if (!profileMatchesFilter(profilePill(p, controller), filter)) return false;
        if (!needle || caps.serverSearch) return true;
        const [line1, line2] = browserMeta(t, p);
        return [p.displayName, p.timezone, p.language, p.state, line1, line2, ...p.tags].some(
          (value) => value.toLowerCase().includes(needle),
        );
      });

  const counts: Record<Filter, number> = {
    all: profiles.length,
    running: profiles.filter((p) => p.state === "running").length,
    ai: profiles.filter((p) => p.state === "running" && controllerOf(p) === "automation").length,
    human: profiles.filter((p) => p.state === "running" && controllerOf(p) === "human").length,
    failed: profiles.filter((p) => p.state === "failed" || p.state === "unknown").length,
    stopped: profiles.filter((p) => p.state === "stopped").length,
  };

  // Header summary line: the counts this page already computes,
  // rendered through the catalog's listSummary template.
  const summaryLine =
    profiles.length > 0
      ? t.listSummary(counts.all, counts.running, counts.ai, counts.human, counts.failed)
      : undefined;

  const isEmpty = loaded && !profiles.length && !query.trim() && filter === "all" && !phoneSelected;
  const openCreate = () => (onCreate ? onCreate() : setCreating(true));

  const typeOptions: readonly (readonly ["all" | "browser" | "phone", string])[] = [
    ["all", t.all],
    ["browser", t.cloudBrowser],
    ["phone", t.cloudPhone],
  ];

  const filterOptions: readonly (readonly [Filter, string])[] = [
    ["all", t.all],
    ["running", t.running],
    ["ai", t.aiOperating],
    ["human", t.humanTakeover],
    ["failed", t.abnormal],
  ];

  let quotaWarning: string | null = null;
  if (
    caps.quota &&
    usage &&
    usage.activeHoursLimit != null &&
    usage.activeHoursLimit > 0 &&
    usage.activeHours >= usage.activeHoursLimit * 0.8
  ) {
    const active = usage.activeHours.toFixed(usage.activeHours % 1 ? 2 : 0);
    quotaWarning = t.quotaHeadsUp(active, String(usage.activeHoursLimit));
  }

  const residentSelected = profiles.filter((p) => selected.has(p.id) && p.resident).length;
  const allShownSelected = shown.length > 0 && shown.every((p) => selected.has(p.id));
  const someShownSelected = shown.some((p) => selected.has(p.id));
  const toggleSelectAll = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allShownSelected) {
        for (const p of shown) next.delete(p.id);
      } else {
        for (const p of shown) next.add(p.id);
      }
      return next;
    });
  };

  const changeView = (next: ListView) => {
    setView(next);
    try {
      window.localStorage.setItem(LIST_VIEW_STORAGE_KEY, next);
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
  };

  const openWatch = (p: BrowserProfile) => {
    setLiveIntent(p.id, "watch");
    onOpen(p);
  };

  const openTakeover = (p: BrowserProfile) => {
    setLiveIntent(p.id, "control");
    onOpen(p);
  };

  const startUrlHost = (p: BrowserProfile): string | null => {
    if (!p.startUrl) return null;
    try {
      return new URL(p.startUrl).host || p.startUrl;
    } catch {
      return p.startUrl;
    }
  };

  const locationText = (p: BrowserProfile): string => {
    const left = p.region || p.timezone || t.direct;
    const right = p.proxyHost || p.tags[0] || "";
    const base = right ? `${left} · ${right}` : left;
    // The chosen cloud placement region rides the same line so
    // the card states where the browser was placed to run.
    return p.placementRegion && p.hostKind !== "node"
      ? `${base} · ${placementRegionLabel(t, p.placementRegion)}`
      : base;
  };

  /**
   * Open-in-new-tab affordance: a real anchor to the profile's
   * detail URL (host-supplied via `detailUrl`), so Cmd/middle
   * click and the context menu behave as on any link. The card
   * and row surfaces themselves stay state-driven open actions —
   * they carry nested interactive controls (select checkbox,
   * inline rename, menus) that cannot nest inside an anchor.
   * On cards it sits in the header corner cluster, right of the
   * pin toggle; on rows it sits in the action area, same order.
   */
  const newTabButton = (p: BrowserProfile) => {
    if (!detailUrl) return null;
    return (
      <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button asChild size="icon-sm" variant="ghost" className="text-muted-foreground">
              <a href={detailUrl(p)} target="_blank" rel="noreferrer" aria-label={t.openInNewTab}>
                <ExternalLink />
              </a>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t.openInNewTab}</TooltipContent>
        </Tooltip>
      </span>
    );
  };

  /** Pin toggle for the card header cluster / row action area:
   * filled brand glyph when pinned, same action as the menu item. */
  const pinButton = (p: BrowserProfile) => {
    if (!canOperate || !caps.pin) return null;
    return (
      <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={p.pinned ? t.unpin : t.pinToTop}
              aria-pressed={Boolean(p.pinned)}
              disabled={Boolean(busy[p.id])}
              className={cn(p.pinned ? "text-link hover:text-link" : "text-muted-foreground")}
              onClick={() => void act(p, "pin", () => adapter.update(p.id, { pinned: !p.pinned }))}
            >
              <Pin className={cn(p.pinned && "fill-current")} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{p.pinned ? t.unpin : t.pinToTop}</TooltipContent>
        </Tooltip>
      </span>
    );
  };

  /** Restart / Stop icon shortcuts, running profiles only. The
   * ⋮ menu keeps both items; these are shortcuts, not replacements. */
  const runStateButtons = (p: BrowserProfile) => {
    if (!canOperate || p.state !== "running") return null;
    const rowBusy = Boolean(busy[p.id]);
    const iconClass = "text-muted-foreground";
    return (
      <>
        <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={t.restart}
                disabled={rowBusy}
                className={iconClass}
                onClick={() =>
                  void act(p, "restart", async () => {
                    await adapter.stop(p.id);
                    await adapter.start(p.id);
                  })
                }
              >
                <RefreshCw />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t.restart}</TooltipContent>
          </Tooltip>
        </span>
        <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={t.stop}
                disabled={rowBusy}
                className={iconClass}
                onClick={() => void stopRow(p.id)}
              >
                <Square />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t.stop}</TooltipContent>
          </Tooltip>
        </span>
      </>
    );
  };

  const primaryAction = (p: BrowserProfile) => {
    const pending = pendingState[p.id];
    const controller = controllerOf(p);
    const actionBusy = busy[p.id] === "start" || busy[p.id] === "stop";
    if (pending || p.state === "starting" || actionBusy) {
      return (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled
          className="h-7 gap-1 rounded-md px-2.5 text-[11px] font-medium"
        >
          <Loader2 className="size-3.5 animate-spin" />
          {pending === "stopping" ? t.stopping : t.startingLabel}
        </Button>
      );
    }
    if (p.state === "running") {
      if (controller === "human" && canOperate) {
        return (
          <Button
            type="button"
            size="sm"
            className="h-7 gap-1 rounded-md bg-warning px-2.5 text-[11px] font-medium text-warning-foreground hover:bg-warning/90"
            onClick={(e) => {
              e.stopPropagation();
              openTakeover(p);
            }}
          >
            <Hand className="size-3.5" /> {t.takeover}
          </Button>
        );
      }
      return (
        <Button
          type="button"
          size="sm"
          className="h-7 gap-1 rounded-md px-2.5 text-[11px] font-medium"
          onClick={(e) => {
            e.stopPropagation();
            onOpen(p);
          }}
        >
          <Eye className="size-3.5" /> {t.open}
        </Button>
      );
    }
    if (p.state === "stopped" || p.state === "failed") {
      return (
        <Button
          type="button"
          size="sm"
          variant={p.state === "failed" ? "destructive" : "default"}
          className={cn(
            "h-7 gap-1 rounded-md px-2.5 text-[11px] font-medium",
            p.state === "failed" &&
              "bg-destructive text-destructive-foreground hover:bg-destructive/90",
          )}
          disabled={!canOperate || Boolean(busy[p.id])}
          onClick={(e) => {
            e.stopPropagation();
            void startRow(p.id);
          }}
        >
          <Play className="size-3.5" /> {t.start}
        </Button>
      );
    }
    return null;
  };

  const moreMenu = (p: BrowserProfile) => {
    const running = p.state === "running";
    const rowBusy = Boolean(busy[p.id]);
    return (
      <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="outline"
                  aria-label={t.more}
                  disabled={rowBusy}
                  className="size-7 rounded-md border-border bg-card text-muted-foreground hover:text-foreground"
                >
                  <MoreVertical />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{t.more}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-44">
            {running && (
              <DropdownMenuItem onClick={() => openWatch(p)}>
                <Eye /> {t.watch}
              </DropdownMenuItem>
            )}
            {running && canOperate && (
              <DropdownMenuItem onClick={() => openTakeover(p)}>
                <Hand /> {t.takeover}
              </DropdownMenuItem>
            )}
            {canOperate && caps.pin && (
              <DropdownMenuItem
                onClick={() =>
                  void act(p, "pin", () => adapter.update(p.id, { pinned: !p.pinned }))
                }
              >
                <Pin className={cn(p.pinned && "fill-current")} /> {p.pinned ? t.unpin : t.pinToTop}
              </DropdownMenuItem>
            )}
            {canOperate && caps.resident && (
              <DropdownMenuItem
                onClick={() =>
                  void act(p, "resident", () => adapter.update(p.id, { resident: !p.resident }))
                }
              >
                <House className={cn(p.resident && "fill-current")} /> {t.resident}
              </DropdownMenuItem>
            )}
            {canOperate && running && (
              <DropdownMenuItem disabled={rowBusy} onClick={() => void stopRow(p.id)}>
                <Square /> {t.stop}
              </DropdownMenuItem>
            )}
            {canOperate && !running && (p.state === "stopped" || p.state === "failed") && (
              <DropdownMenuItem disabled={rowBusy} onClick={() => void startRow(p.id)}>
                <Play /> {t.start}
              </DropdownMenuItem>
            )}
            {canOperate && running && (
              <DropdownMenuItem
                disabled={rowBusy}
                onClick={() =>
                  void act(p, "restart", async () => {
                    await adapter.stop(p.id);
                    await adapter.start(p.id);
                  })
                }
              >
                <RefreshCw /> {t.restart}
              </DropdownMenuItem>
            )}
            {canOperate && (!running || caps.proxyWhileRunning) && (
              <DropdownMenuItem onClick={() => setProxyFor(p)}>
                <Network /> {t.changeProxy}
              </DropdownMenuItem>
            )}
            {canOperate && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setCloneSource(p)}>
                  <Copy /> {t.clone}
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuItem onClick={() => setSnapshotsFor(p)}>
              <Camera /> {t.snapshots}
            </DropdownMenuItem>
            {canOperate && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={running}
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

  const renderRowError = (p: BrowserProfile, rowError?: string, className = "") => {
    if (!rowError) return null;
    return (
      <div
        className={cn("flex items-center gap-1 text-[11px] leading-4 text-destructive", className)}
      >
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
    const startedAt = Number.isNaN(serverStarted) ? startedAtRef.current.get(p.id) : serverStarted;
    return startedAt != null ? Math.max(0, (now - startedAt) / 1000) : null;
  };

  const renderCard = (p: BrowserProfile) => {
    const controller = controllerOf(p);
    const pillProfile = profilePill(p, controller);
    const pending = pendingState[p.id];
    const rowError = rowErrors[p.id];
    // The preview area keeps the session action error; the line
    // under it falls back to the reason the backend recorded for
    // the failure (Cloud), so a failed card explains itself
    // without a click — and never shows the same text twice.
    const recordedError = p.state === "failed" ? (p.startFailure?.message ?? undefined) : undefined;
    const isSelected = selected.has(p.id);
    const runtimeSeconds = profileRuntime(p);
    const running = p.state === "running";
    const runtimeLabel =
      running && runtimeSeconds != null ? formatRuntime(t, runtimeSeconds) : null;
    const failed = p.state === "failed" || p.state === "unknown";
    const human = running && controller === "human";
    const host = startUrlHost(p) ?? p.proxyHost ?? t.direct;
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
          "group flex h-full cursor-pointer flex-col overflow-hidden rounded-lg border bg-card vt-card-lift vt-grad-ring",
          isSelected
            ? "border-primary ring-1 ring-primary"
            : failed
              ? "border-destructive/50"
              : human
                ? "border-warning/60"
                : "border-border",
        )}
      >
        <div
          className="vt-preview-frame"
          data-rim={
            running ? "running" : failed || pending || p.state !== "stopped" ? "soft" : undefined
          }
        >
          <div className="relative flex aspect-video w-full shrink-0 flex-col overflow-hidden bg-sidebar">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted px-2.5 py-1">
              <div className="flex min-w-0 items-center gap-1">
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-border" />
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-border" />
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-border" />
                <span className="ml-1 truncate font-mono text-[10px] text-muted-foreground">
                  {host}
                </span>
              </div>
              {p.screen && (
                <span className="shrink-0 font-mono text-[10px] text-brand">
                  {screenLabel(p.screen)}
                </span>
              )}
            </div>
            <div className="relative min-h-0 flex-1">
              <ProfileThumb
                adapter={adapter}
                profile={p}
                t={t}
                pending={pending}
                bumpAt={bumpAt[p.id]}
                rowError={rowError}
                compact
              />
            </div>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 px-4 pt-3">
          <div className="flex min-w-0 items-center gap-2">
            {canOperate && (
              <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                <Checkbox
                  aria-label={p.displayName}
                  checked={isSelected}
                  onCheckedChange={() => toggleSelected(p.id)}
                />
              </span>
            )}
            <div className="flex min-w-0 items-center gap-1.5">
              <NameEditor
                t={t}
                profile={p}
                canOperate={canOperate}
                busy={Boolean(busy[p.id])}
                onRename={(name) => renameRow(p, name)}
                hidePinnedMark
              />
              {p.pinned && !(canOperate && caps.pin) && (
                <Pin
                  aria-label={t.pinToTop}
                  className="size-3.5 shrink-0 fill-current text-foreground"
                />
              )}
              {p.resident && (
                <House aria-label={t.resident} className="size-3.5 shrink-0 text-info" />
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {pinButton(p)}
            {newTabButton(p)}
            <StatusPill t={t} profile={pillProfile} pending={pending} className="shrink-0" />
          </div>
        </div>
        <p
          className="truncate px-4 pt-0.5 text-[11px] leading-4 text-muted-foreground"
          title={locationText(p)}
        >
          {locationText(p)}
        </p>
        {renderRowError(p, rowError ?? recordedError, "px-4 pt-1")}
        <div className="mt-auto flex items-center justify-between gap-2 px-4 pt-2 pb-2 font-mono text-[11px] leading-4 tabular-nums text-muted-foreground">
          <span className="truncate">{p.region || p.proxyHost || t.direct}</span>
          <span className="shrink-0">{runtimeLabel ?? "—"}</span>
        </div>
        <QuotaStopNotice t={t} profile={p} onBuy={quotaBuyAction} className="px-4 pb-2" />
        <div className="flex items-center justify-between gap-2 border-t border-border bg-sidebar px-4 py-2.5">
          {primaryAction(p) ?? <span />}
          <div className="flex items-center gap-1.5">
            {runStateButtons(p)}
            {moreMenu(p)}
          </div>
        </div>
      </div>
    );
  };

  const renderListRow = (p: BrowserProfile) => {
    const controller = controllerOf(p);
    const pillProfile = profilePill(p, controller);
    const pending = pendingState[p.id];
    // A session action error wins; otherwise a failed profile
    // shows the reason the backend recorded for the failure
    // (Cloud), so the row explains itself without a click.
    const rowError =
      rowErrors[p.id] ??
      (p.state === "failed" ? (p.startFailure?.message ?? undefined) : undefined);
    const isSelected = selected.has(p.id);
    const runtimeSeconds = profileRuntime(p);
    const running = p.state === "running";
    const runtimeLabel =
      running && runtimeSeconds != null ? formatRuntime(t, runtimeSeconds) : null;
    const detail = startUrlHost(p) ?? p.tags[0] ?? "";
    return (
      <TableRow
        key={p.id}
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
          "border-border focus-visible:bg-sidebar focus-visible:outline-none",
          isSelected && "bg-muted/40",
        )}
      >
        {canOperate && (
          <TableCell className="w-10 py-3 pr-0 pl-3">
            <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <Checkbox
                aria-label={p.displayName}
                checked={isSelected}
                onCheckedChange={() => toggleSelected(p.id)}
              />
            </span>
          </TableCell>
        )}
        <TableCell className="min-w-52 py-3 pl-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <Globe className="size-4 shrink-0 text-brand" aria-hidden />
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
              <span className="truncate font-mono text-[11px] leading-4 text-muted-foreground">
                {p.tags.length ? p.tags.join(" · ") : p.proxyHost || p.timezone}
              </span>
            </div>
          </div>
        </TableCell>
        <TableCell className="py-3">
          <span className="block max-w-36 truncate text-[13px] leading-[18px]">
            {p.region || p.timezone}
          </span>
          <span className="block max-w-36 truncate font-mono text-[11px] leading-4 text-muted-foreground">
            {p.proxyHost || t.direct}
          </span>
        </TableCell>
        <TableCell className="py-3">
          {typeTabs && <span className="block text-[13px] leading-[18px]">{t.cloudBrowser}</span>}
          <span className="block font-mono text-[11px] leading-4 text-muted-foreground">
            {p.screen ? screenLabel(p.screen) : "—"}
          </span>
        </TableCell>
        <TableCell className="max-w-[260px] py-3">
          <div className="flex min-w-0 items-center gap-2">
            <StatusPill t={t} profile={pillProfile} pending={pending} />
            {detail && (
              <span
                className={cn(
                  "truncate text-[12px] leading-4",
                  controller === "human"
                    ? "text-warning-muted-foreground"
                    : "text-muted-foreground",
                )}
              >
                {detail}
              </span>
            )}
          </div>
          <QuotaStopNotice t={t} profile={p} onBuy={quotaBuyAction} className="mt-1" />
        </TableCell>
        <TableCell className="py-3 font-mono text-xs tabular-nums text-muted-foreground">
          {runtimeLabel ?? "—"}
        </TableCell>
        <TableCell className="py-3 pr-3">
          <div
            className="flex items-center justify-end gap-1.5"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {primaryAction(p)}
            {pinButton(p)}
            {newTabButton(p)}
            {runStateButtons(p)}
            {moreMenu(p)}
          </div>
        </TableCell>
      </TableRow>
    );
  };

  const listColSpan = canOperate ? 7 : 6;
  const filterPills: readonly (readonly [Filter, string])[] = filterOptions;

  return (
    <TooltipProvider>
      <section>
        <PageHeader title={t.browsers} summary={summaryLine} />

        {phoneSelected && (
          <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-card px-6 py-20 text-center">
            <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Smartphone className="size-5" aria-hidden />
            </span>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <h2 className="text-[15px] leading-[22px] font-semibold tracking-tight">
                {t.cloudPhoneSoonTitle}
              </h2>
              <span className="rounded-sm bg-brand-muted px-1.5 py-0.5 text-[10px] leading-3 font-medium text-brand-muted-foreground">
                {t.comingSoon}
              </span>
            </div>
            <p className="max-w-md text-xs leading-5 text-muted-foreground">
              {t.cloudPhoneSoonHint}
            </p>
          </div>
        )}

        {quotaWarning && !phoneSelected && (
          <p className="mb-3 text-xs text-warning">{quotaWarning}</p>
        )}

        <div className="mb-5 rounded-lg bg-card p-2 shadow-[var(--vt-card-shadow)] ring-1 ring-border">
          <div className="flex flex-wrap items-center gap-2">
            {typeTabs && (
              <span
                role="group"
                aria-label={t.instanceTypeLabel}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-muted p-1"
              >
                {typeOptions.map(([value, label]) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-pressed={typeFilter === value}
                    className={cn(
                      "h-6 gap-1 rounded-sm px-2.5 text-[11px] font-medium",
                      typeFilter === value
                        ? "bg-popover text-foreground shadow-sm hover:bg-popover"
                        : "text-muted-foreground",
                    )}
                    onClick={() => {
                      setTypeFilter(value);
                      if (value === "phone") {
                        setQuery("");
                        setFilter("all");
                        setSelected(new Set());
                      }
                    }}
                  >
                    {value === "browser" && <Globe className="size-3.5" aria-hidden />}
                    {value === "phone" && <Smartphone className="size-3.5" aria-hidden />}
                    {label}
                    {value === "phone" && (
                      <span className="rounded-sm bg-muted px-1 py-px text-[9px] leading-3 font-normal text-muted-foreground">
                        {t.comingSoon}
                      </span>
                    )}
                  </Button>
                ))}
              </span>
            )}
            <span className="min-w-0 flex-1" />
            <InputGroup className="h-8 w-full rounded-md border-border bg-sidebar sm:w-56">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                placeholder={t.searchPlaceholder}
                value={query}
                disabled={phoneSelected}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={t.search}
                className="text-[13px]"
              />
            </InputGroup>
            <div
              role="group"
              aria-label={t.browsers}
              className="inline-flex h-8 items-center gap-0.5 rounded-md border border-border bg-muted p-0.5"
            >
              {(["card", "list"] as const).map((value) => {
                const label = value === "card" ? t.grid : t.list;
                return (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={label}
                    aria-pressed={view === value}
                    className={cn(
                      "h-6 gap-1 rounded-sm px-2.5 text-[11px] font-medium",
                      view === value
                        ? "bg-popover text-foreground shadow-sm hover:bg-popover"
                        : "text-muted-foreground",
                    )}
                    onClick={() => changeView(value)}
                  >
                    {value === "card" ? (
                      <LayoutGrid className="size-3.5" />
                    ) : (
                      <ListIcon className="size-3.5" />
                    )}
                    {label}
                  </Button>
                );
              })}
            </div>
            {canOperate && (
              <Button
                type="button"
                size="default"
                disabled={phoneSelected}
                title={phoneSelected ? t.comingSoon : undefined}
                className="h-8 gap-1 rounded-md px-4 text-[13px] font-medium"
                onClick={openCreate}
              >
                <Plus className="size-4" /> {t.createAction}
              </Button>
            )}
          </div>
          <div
            className={cn(
              "mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-border/70 px-1 pt-2",
              phoneSelected && "hidden",
            )}
          >
            <div role="group" aria-label={t.browsers} className="flex flex-wrap items-center gap-2">
              {filterPills.map(([key, label]) => (
                <Button
                  key={key}
                  type="button"
                  variant="ghost"
                  aria-pressed={filter === key}
                  className={cn(
                    "h-7 gap-1.5 rounded-full px-3 py-1 text-xs font-medium",
                    filter === key
                      ? "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                  onClick={() => setFilter(key)}
                >
                  {label}
                  <span className="font-mono text-[11px] tabular-nums">{counts[key]}</span>
                </Button>
              ))}
            </div>

            {canOperate && profiles.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-sidebar px-2 text-[11px] font-medium">
                  <Checkbox
                    aria-label={t.selectAll}
                    checked={allShownSelected ? true : someShownSelected ? "indeterminate" : false}
                    onCheckedChange={toggleSelectAll}
                  />
                  <span>
                    {selected.size > 0
                      ? `${t.selectAll} (${t.selectedCount(selected.size)})`
                      : t.selectAll}
                  </span>
                </label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 rounded-md border-border bg-card px-2 text-[11px] font-medium"
                  disabled={batchBusy !== null || selected.size === 0}
                  onClick={() => void runBatch("start", [...selected])}
                >
                  {batchBusy === "start" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Play className="size-3.5" />
                  )}
                  {t.start}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 rounded-md border-border bg-card px-2 text-[11px] font-medium"
                  disabled={batchBusy !== null || selected.size === 0}
                  onClick={() => void runBatch("stop", [...selected])}
                >
                  {batchBusy === "stop" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Square className="size-3.5" />
                  )}
                  {t.stop}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 rounded-md border-border bg-card px-2 text-[11px] font-medium text-destructive hover:bg-destructive-muted/40 hover:text-destructive"
                  disabled={batchBusy !== null || selected.size === 0}
                  onClick={() => setConfirmBatchDelete(true)}
                >
                  <Trash2 className="size-3.5" />
                  {t.delete}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t.clearSelection}
                  disabled={batchBusy !== null || selected.size === 0}
                  className="text-muted-foreground"
                  onClick={() => {
                    setSelected(new Set());
                    setBatchFailure(null);
                  }}
                >
                  <X />
                </Button>
              </div>
            )}
          </div>
        </div>

        {batchFailure && (
          <p className="mb-3 rounded-md border border-destructive/30 bg-destructive-muted px-3 py-2 text-xs text-destructive-muted-foreground">
            {t.batchFailedSummary(batchFailure.count, batchFailure.details, batchFailure.action)}
          </p>
        )}

        {!canOperate && loaded && profiles.length > 0 && (
          <p className="mb-4 text-xs text-muted-foreground">{t.viewOnlyNotice}</p>
        )}

        {error && (
          <div className="mb-4">
            <ErrorRetry message={error} retryLabel={t.retry} onRetry={() => void load()} />
          </div>
        )}

        {!loaded && showSkeleton && !error && !phoneSelected && (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3" aria-hidden>
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="overflow-hidden rounded-lg border border-border bg-card">
                <Skeleton className="aspect-video w-full rounded-none" />
                <div className="flex items-start justify-between gap-2 px-4 pt-3">
                  <div className="space-y-1.5">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                  <Skeleton className="h-5 w-16 rounded-full" />
                </div>
                <div className="flex items-center justify-between px-4 py-3">
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="h-3 w-20" />
                </div>
                <div className="flex items-center justify-between border-t border-border bg-sidebar px-4 py-2.5">
                  <Skeleton className="h-7 w-20 rounded-md" />
                  <Skeleton className="size-7 rounded-md" />
                </div>
              </div>
            ))}
          </div>
        )}

        {loaded &&
          shown.length > 0 &&
          !error &&
          !phoneSelected &&
          (view === "card" ? (
            <section
              aria-label={typeTabs ? t.cloudBrowser : t.browsers}
              className="flex flex-col gap-3"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Globe className="size-[18px] text-foreground" aria-hidden />
                  <h2 className="text-[15px] leading-[22px] font-semibold">
                    {typeTabs ? t.cloudBrowser : t.browsers}
                  </h2>
                  <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs tabular-nums text-muted-foreground">
                    {shown.length}
                  </span>
                </div>
                <span className="text-[11px] text-muted-foreground">{t.previewHint}</span>
              </div>
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
                {shown.map((p) => renderCard(p))}
              </div>
            </section>
          ) : (
            <div className="overflow-hidden rounded-lg border border-border bg-card">
              <Table className="min-w-[880px] text-[13px]">
                <TableHeader>
                  <TableRow className="border-border bg-sidebar hover:bg-sidebar">
                    {canOperate && (
                      <TableHead className="w-10 py-2.5 pr-0 pl-3">
                        <Checkbox
                          aria-label={t.selectAll}
                          checked={
                            allShownSelected ? true : someShownSelected ? "indeterminate" : false
                          }
                          onCheckedChange={toggleSelectAll}
                        />
                      </TableHead>
                    )}
                    <TableHead className="py-2.5 pl-3 text-[11px] font-medium whitespace-nowrap text-muted-foreground">
                      {t.colInstance}
                    </TableHead>
                    <TableHead className="px-3 py-2.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground">
                      {t.colRegion}
                    </TableHead>
                    <TableHead className="px-3 py-2.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground">
                      {t.colFormFactor}
                    </TableHead>
                    <TableHead className="px-3 py-2.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground">
                      {t.colStatus}
                    </TableHead>
                    <TableHead className="px-3 py-2.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground">
                      {t.colRuntime}
                    </TableHead>
                    <TableHead className="py-2.5 pr-3 pl-3 text-right text-[11px] font-medium whitespace-nowrap text-muted-foreground">
                      {t.colActions}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>{shown.map((p) => renderListRow(p))}</TableBody>
              </Table>
            </div>
          ))}

        {loaded &&
          !shown.length &&
          !error &&
          !phoneSelected &&
          (isEmpty ? (
            <div className="flex flex-col items-center justify-center gap-4 rounded-lg border border-dashed border-border bg-card py-16 text-center">
              <p className="text-sm text-muted-foreground">{t.empty}</p>
              {canOperate && (
                <Button
                  type="button"
                  size="default"
                  onClick={openCreate}
                  className="h-8 gap-1 px-4 text-[13px]"
                >
                  <Plus className="size-4" /> {t.newBrowser}
                </Button>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border bg-card py-16 text-center">
              <p className="text-sm text-muted-foreground">{t.noMatch}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                  setTypeFilter("all");
                }}
              >
                {t.resetFilters}
              </Button>
            </div>
          ))}

        {nextToken && !phoneSelected && (
          <div className="mt-4 text-center">
            <Button
              type="button"
              variant="outline"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore && <Loader2 className="animate-spin" />}
              {t.more} ({t.showingOf(profiles.length, totalSize ?? profiles.length)})
            </Button>
          </div>
        )}

        <QuotaHoursDialog t={t} open={quotaDialogOpen} onClose={() => setQuotaDialogOpen(false)} />
        <ConfirmDialog
          open={confirmDelete !== null}
          title={t.confirmDeleteProfile(confirmDelete?.displayName ?? "")}
          description={t.deleteProfileBody}
          confirmLabel={
            confirmDelete && busy[confirmDelete.id] === "delete" ? t.deleting : t.delete
          }
          cancelLabel={t.cancel}
          busy={Boolean(confirmDelete && busy[confirmDelete.id])}
          onClose={() => setConfirmDelete(null)}
          onConfirm={() => {
            const target = confirmDelete;
            if (!target) return;
            void act(target, "delete", () => adapter.remove(target.id)).then(() =>
              setConfirmDelete(null),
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
            snapshotsUrl={detailUrl ? `${detailUrl(snapshotsFor)}/snapshots` : undefined}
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
        <ProxyEditorDialog
          adapter={adapter}
          locale={locale}
          t={t}
          profile={proxyFor}
          running={proxyFor?.state === "running"}
          onClose={() => setProxyFor(null)}
          onSave={async (value) => {
            if (!proxyFor) return;
            await saveProxy(proxyFor, value);
          }}
        />
      </section>
    </TooltipProvider>
  );
}
