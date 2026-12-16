/**
 * Browser detail page (@veltab/console): header with back/name/
 * state/actions, embedded remote view (watch/takeover, lease
 * countdown, heartbeat, return-to-AI, pop out, close), environment
 * self-check, settings editing with running locks and dirty save,
 * snapshots dialog, extensions, logs + disk + clean cache, and a
 * right rail with lease, connection info and status. Edition
 * differences are adapter capabilities, not forks.
 */
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@veltab/ui/components/ui/card";
import { Input } from "@veltab/ui/components/ui/input";
import { Label } from "@veltab/ui/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import { Separator } from "@veltab/ui/components/ui/separator";
import { Switch } from "@veltab/ui/components/ui/switch";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import {
  ArrowLeft,
  Camera,
  Copy,
  Eye,
  Hand,
  Loader2,
  Lock,
  Monitor,
  Play,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BrowserAdapter,
  BrowserProfile,
  ProxyCheckResult,
  RemoteSession,
  SelfcheckItem,
  VaultEntrySummary,
} from "./adapter";
import {
  backendLabel,
  chromeVersionLabel,
  controllerLabel,
  CopyButton,
  engineLabel,
  ErrorRetry,
  formatDate,
  isValidProxy,
  platformLabel,
  ResidentPill,
  SCREEN_OPTIONS,
  screenLabel,
  StatusPill,
  stopRemoteHeartbeat,
  useVisiblePolling,
} from "./browser-shared";
import { ConfirmDialog } from "./confirm-dialog";
import { TagInput } from "./form-controls";
import { messages, type Locale, type Messages } from "./i18n/index";
import { LanguageSelect, TimezoneSelect } from "./locale-select";
import { RemotePlayer } from "./remote-player";
import {
  nextNullLeasePolls,
  restoreLiveMode,
  shouldExitControlView,
} from "./remote-player-logic";
import { SnapshotsDialog } from "./snapshots-dialog";
import type { ToastFn } from "./toast";

interface SettingsForm {
  displayName: string;
  timezone: string;
  language: string;
  proxyUri: string;
  proxyTouched: boolean;
  tags: string[];
  platform: string;
  screen: string;
  startUrl: string;
  idleStopMinutes: string;
  autoSnapshotHours: string;
}

function formFrom(profile: BrowserProfile): SettingsForm {
  return {
    displayName: profile.displayName,
    timezone: profile.timezoneAuto ? "auto" : profile.timezone,
    language: profile.languageAuto ? "auto" : profile.language,
    // Masked by the API; only sent back if the user edits it.
    proxyUri: profile.proxyUriMasked ?? "",
    proxyTouched: false,
    tags: profile.tags,
    platform: profile.platform ?? "windows",
    screen: profile.screen ?? "1920x1080",
    startUrl: profile.startUrl ?? "",
    idleStopMinutes:
      profile.idleStopMinutes == null ? "" : String(profile.idleStopMinutes),
    autoSnapshotHours:
      profile.autoSnapshotHours == null
        ? ""
        : String(profile.autoSnapshotHours),
  };
}

/**
 * Fetch-then-copy action: the value is produced only at click
 * time and written straight to the clipboard — for passwords it
 * comes from the adapter's reveal call (audit-logged
 * server-side); the plaintext is never rendered and never held
 * in component state.
 */
function FetchCopyButton({
  t,
  label,
  onFetch,
}: {
  t: Messages;
  label?: string;
  onFetch: () => Promise<string>;
}) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    try {
      const value = await onFetch();
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Reveal or clipboard failures surface via the caller's toast.
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      type="button"
      variant="link"
      size="xs"
      className="h-auto shrink-0 px-0"
      disabled={busy}
      onClick={() => void copy()}
    >
      {copied ? t.copied : (label ?? t.copyPassword)}
    </Button>
  );
}

/**
 * Vault entries linked to this browser (capability: vault).
 * Lists metadata only; the password moves solely through the
 * reveal-then-clipboard path above.
 */
function VaultCredentials({
  adapter,
  profileId,
  t,
}: {
  adapter: BrowserAdapter;
  profileId: string;
  t: Messages;
}) {
  const [entries, setEntries] = useState<VaultEntrySummary[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    adapter
      .listVaultEntries?.(profileId)
      .then((rows) => {
        if (!cancelled) setEntries(rows);
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [adapter, profileId]);
  if (entries === null) return null;
  if (entries.length === 0) {
    return <p className="text-xs text-muted-foreground">{t.vaultNone}</p>;
  }
  return (
    <ul className="divide-y divide-border">
      {entries.map((entry) => (
        <li key={entry.id} className="flex items-center gap-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{entry.site}</p>
            <p className="truncate font-mono text-xs text-muted-foreground">
              {entry.username}
            </p>
          </div>
          <FetchCopyButton
            t={t}
            label={t.copyUsername}
            onFetch={() => Promise.resolve(entry.username)}
          />
          <FetchCopyButton
            t={t}
            onFetch={() => adapter.revealVaultPassword!(entry.id)}
          />
        </li>
      ))}
    </ul>
  );
}

/** Skeleton blocks reserve their final size from the first paint
 * but only fade in after `delayMs`, so fast loads never flash. */
function useDelayedVisible(active: boolean, delayMs = 200): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    const timer = setTimeout(() => setVisible(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return visible;
}

function useLeaseClock(expiresAt: string | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  if (!expiresAt) return null;
  const msLeft = Math.max(0, new Date(expiresAt).getTime() - now);
  return `${String(Math.floor(msLeft / 60000)).padStart(2, "0")}:${String(
    Math.floor((msLeft % 60000) / 1000),
  ).padStart(2, "0")}`;
}

function LeaseCountdown({
  expiresAt,
  format,
}: {
  expiresAt: string;
  format: (clock: string) => string;
}) {
  const clock = useLeaseClock(expiresAt);
  if (!clock) return null;
  return (
    <p className="font-mono text-[28px] font-semibold leading-none tabular-nums">
      {format(clock)}
    </p>
  );
}

/** Reject after `ms` so a hung request surfaces the retry state
 * instead of an endless skeleton. The underlying request may still
 * land later; the next poll clears the error. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    }),
  ]);
}

/** Loading placeholder isomorphic to the real detail layout: same
 * header row, remote-view card chrome, grid and rail card sizes, so
 * content replacing it does not shift anything. */
function DetailSkeleton({ visible }: { visible: boolean }) {
  return (
    <div
      aria-hidden
      className={`transition-opacity duration-200 motion-reduce:transition-none ${
        visible ? "opacity-100" : "opacity-0"
      }`}
    >
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Skeleton className="size-9 shrink-0 rounded-md" />
        <div className="min-w-0 space-y-1.5">
          <div className="flex items-center gap-2.5">
            <Skeleton className="h-6 w-44" />
            <Skeleton className="h-6 w-16 rounded-full" />
          </div>
          <Skeleton className="h-3.5 w-64 max-w-full" />
        </div>
        <span className="flex-1" />
        <Skeleton className="hidden h-9 w-24 sm:block" />
        <Skeleton className="hidden h-9 w-24 sm:block" />
      </div>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-4">
          <Card className="gap-0 overflow-hidden p-0">
            <div className="flex items-end gap-3 border-b border-border px-3 pt-2.5">
              <span className="flex gap-1.5 pb-2.5">
                <Skeleton className="size-2.5 rounded-full" />
                <Skeleton className="size-2.5 rounded-full" />
                <Skeleton className="size-2.5 rounded-full" />
              </span>
              <Skeleton className="h-8 w-40 rounded-b-none" />
            </div>
            <div className="border-b border-border px-3 py-2">
              <Skeleton className="h-8 w-full" />
            </div>
            <div className="flex min-h-72 flex-col items-center justify-center gap-2.5 px-6 py-10">
              <Skeleton className="size-8 rounded-lg" />
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-4 w-72 max-w-full" />
              <Skeleton className="mt-2 h-9 w-28" />
            </div>
          </Card>
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-36" />
            </CardHeader>
            <CardContent>
              <Skeleton className="h-4 w-64 max-w-full" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-32" />
            </CardHeader>
            <CardContent className="space-y-3.5">
              <div className="grid gap-3.5 sm:grid-cols-2">
                {Array.from({ length: 4 }, (_, i) => (
                  <div key={i} className="space-y-1.5">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-9 w-full" />
                  </div>
                ))}
              </div>
              <Skeleton className="h-9 w-24" />
            </CardContent>
          </Card>
        </div>
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-28" />
            </CardHeader>
            <CardContent className="space-y-2.5">
              <Skeleton className="h-4 w-48 max-w-full" />
              <Skeleton className="h-9 w-full" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-24" />
            </CardHeader>
            <CardContent className="space-y-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-24 w-full" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-24" />
            </CardHeader>
            <CardContent className="space-y-3">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="flex items-center justify-between gap-4">
                  <Skeleton className="h-3.5 w-16" />
                  <Skeleton className="h-3.5 w-28" />
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function ExtensionsCard({
  adapter,
  locale,
  id,
  canOperate,
  toast,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  id: string;
  canOperate: boolean;
  toast?: ToastFn;
}) {
  const t = messages(locale);
  const [extensions, setExtensions] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    try {
      setExtensions(await adapter.listExtensions(id));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : t.loadFailed);
    }
  }, [adapter, id, t]);
  useEffect(() => {
    void load();
  }, [load]);
  const skeletonVisible = useDelayedVisible(extensions === null && !error);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
      setNotice(t.extensionRestartHint);
    } catch (e) {
      setError(e instanceof Error ? e.message : t.actionFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-base">{t.extensions}</CardTitle>
        {canOperate && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                void act(async () => {
                  await adapter.installExtension(id, file);
                  toast?.(t.extInstalled, "success");
                });
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              <Upload /> {t.installExtension}
            </Button>
          </>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        {error && <p className="text-[13px] text-destructive">{error}</p>}
        {notice && (
          <p className="text-[13px] text-muted-foreground">{notice}</p>
        )}
        {extensions === null && !error && (
          <Skeleton
            aria-hidden
            className={`h-9 w-full rounded-lg transition-opacity duration-200 motion-reduce:transition-none ${
              skeletonVisible ? "opacity-100" : "opacity-0"
            }`}
          />
        )}
        {extensions !== null && extensions.length === 0 && (
          <p className="text-[13px] text-muted-foreground">{t.noExtensions}</p>
        )}
        {(extensions ?? []).map((name) => (
          <div
            key={name}
            className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-1.5 transition-colors hover:bg-muted/40"
          >
            <span className="flex min-w-0 items-center gap-2 font-mono text-[13px]">
              <Puzzle className="size-3.5 shrink-0 text-primary" />
              <span className="truncate">{name}</span>
            </span>
            {canOperate && (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={t.delete}
                disabled={busy}
                onClick={() => setConfirmDelete(name)}
              >
                <Trash2 />
              </Button>
            )}
          </div>
        ))}
      </CardContent>
      <ConfirmDialog
        open={confirmDelete !== null}
        title={t.confirmDeleteExtension(confirmDelete ?? "")}
        confirmLabel={t.delete}
        cancelLabel={t.cancel}
        busy={busy}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          const name = confirmDelete;
          if (!name) return;
          void act(() => adapter.removeExtension(id, name)).then(() =>
            setConfirmDelete(null),
          );
        }}
      />
    </Card>
  );
}

function LogsDiskCard({
  adapter,
  locale,
  id,
  canOperate,
  toast,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  id: string;
  canOperate: boolean;
  toast?: ToastFn;
}) {
  const t = messages(locale);
  const [logs, setLogs] = useState("");
  const [notice, setNotice] = useState("");
  const [cleaning, setCleaning] = useState(false);
  const [disk, setDisk] = useState<{ totalMb: number; cacheMb: number } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async () => {
    try {
      const [logResult, diskResult] = await Promise.all([
        adapter.logs(id),
        adapter.disk(id),
      ]);
      setLogs(logResult ?? "");
      setDisk(diskResult);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : t.loadFailed);
    } finally {
      setLoaded(true);
    }
  }, [adapter, id, t]);
  useEffect(() => {
    void load();
  }, [load]);
  const skeletonVisible = useDelayedVisible(!loaded && !error);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-base">
          {t.logs} · {t.diskUsage}
          {disk
            ? ` ${t.totalLabel} ${disk.totalMb} MB · ${t.cacheLabel} ${disk.cacheMb} MB`
            : ""}
        </CardTitle>
        <span className="flex gap-2">
          {canOperate && adapter.capabilities.cleanCache !== false && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={cleaning}
              onClick={async () => {
                setCleaning(true);
                setNotice("");
                try {
                  await adapter.cleanCache(id);
                  setNotice(t.cacheCleaned);
                  toast?.(t.cacheCleaned, "success");
                  await load();
                } catch (e) {
                  setError(e instanceof Error ? e.message : t.actionFailed);
                } finally {
                  setCleaning(false);
                }
              }}
            >
              {cleaning && <Loader2 className="animate-spin" />}
              {t.cleanCache}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void load()}
          >
            <RefreshCw /> {t.refresh}
          </Button>
        </span>
      </CardHeader>
      <CardContent>
        {error && <p className="text-[13px] text-destructive">{error}</p>}
        {notice && (
          <p className="mb-2 text-[13px] text-muted-foreground">{notice}</p>
        )}
        {!loaded && !error ? (
          <Skeleton
            aria-hidden
            className={`h-24 w-full rounded-lg transition-opacity duration-200 motion-reduce:transition-none ${
              skeletonVisible ? "opacity-100" : "opacity-0"
            }`}
          />
        ) : (
          <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-muted/30 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">
            {logs || t.noLogs}
          </pre>
        )}
      </CardContent>
    </Card>
  );
}

export function BrowserDetail({
  adapter,
  locale,
  profileId,
  initialProfile,
  canOperate = true,
  toast,
  onBack,
  onChanged,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  profileId: string;
  /** Row the list already has: rendered immediately (actions locked)
   * while the full detail loads silently behind it, so opening a
   * browser never flashes a skeleton. */
  initialProfile?: BrowserProfile | null;
  canOperate?: boolean;
  toast?: ToastFn;
  onBack: () => void;
  onChanged?: () => Promise<void> | void;
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const showPlatform = Boolean(caps.platformScreen || caps.platform);
  const showScreen = Boolean(caps.platformScreen);
  const initial =
    initialProfile?.id === profileId ? initialProfile : null;
  const [detail, setDetail] = useState<BrowserProfile | null>(initial);
  // False until the first full detail lands; known list data is shown
  // meanwhile with actions locked, then silently completed in place.
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmMigrate, setConfirmMigrate] = useState(false);
  const [live, setLive] = useState<RemoteSession | null>(null);
  const [selfcheck, setSelfcheck] = useState<SelfcheckItem[] | null>(null);
  const [proxyResult, setProxyResult] = useState<ProxyCheckResult | null>(
    null,
  );
  // Settings form; initialized once per browser so polling the
  // detail never clobbers edits in progress.
  const [form, setForm] = useState<SettingsForm | null>(() =>
    initial ? formFrom(initial) : null,
  );
  const initialRef = useRef(initialProfile);
  initialRef.current = initialProfile;
  const tRef = useRef(t);
  tRef.current = t;
  const hydratedRef = useRef(false);
  const loadSeqRef = useRef(0);
  // Consecutive detail polls that reported no lease at all; the
  // stale-control backstop below reads it (see remote-player-logic).
  const nullLeasePollsRef = useRef(0);

  const load = useCallback(
    async (resetForm = false) => {
      const seq = ++loadSeqRef.current;
      try {
        const next = await withTimeout(adapter.get(profileId), 15000);
        if (seq !== loadSeqRef.current) return;
        nullLeasePollsRef.current = nextNullLeasePolls(
          nullLeasePollsRef.current,
          next.lease != null,
        );
        setDetail(next);
        setError("");
        // Before hydration the form only mirrors list data (inputs are
        // locked), so completing it from the full detail is safe;
        // afterwards polling never clobbers edits in progress.
        setForm((current) =>
          resetForm || !current || !hydratedRef.current
            ? formFrom(next)
            : current,
        );
        hydratedRef.current = true;
        setHydrated(true);
      } catch (e) {
        if (seq !== loadSeqRef.current) return;
        setError(
          e instanceof Error && e.message !== "timeout"
            ? e.message
            : tRef.current.loadFailed,
        );
      }
    },
    [adapter, profileId],
  );

  useEffect(() => {
    const seed =
      initialRef.current?.id === profileId ? initialRef.current : null;
    setDetail(seed);
    setForm(seed ? formFrom(seed) : null);
    hydratedRef.current = false;
    setHydrated(false);
    setError("");
    setNotice("");
    setLive(null);
    setSelfcheck(null);
    setProxyResult(null);
    void load();
  }, [load, profileId]);

  // Detail poll every 15s, paused while the tab is hidden with one
  // immediate refresh when it becomes visible again.
  useVisiblePolling(() => void load(), 15000);

  const leaseExpiresAt = detail?.lease?.expiresAt ?? null;

  // Keep human control lease alive while embedded control is open.
  useEffect(() => {
    if (live?.mode !== "control") return;
    const timer = setInterval(() => {
      void adapter.lease(profileId, "heartbeat").catch(() => {});
    }, 2 * 60 * 1000);
    return () => clearInterval(timer);
  }, [live?.mode, adapter, profileId]);

  // Entering control starts the no-lease poll counter from zero:
  // the polls that ran before the acquire knew nothing about the
  // lease this session is about to hold.
  const liveMode = live?.mode ?? null;
  const prevLiveModeRef = useRef(liveMode);
  useEffect(() => {
    if (liveMode === "control" && prevLiveModeRef.current !== "control")
      nullLeasePollsRef.current = 0;
    prevLiveModeRef.current = liveMode;
  }, [liveMode]);

  // Drop the control view and re-enter as a watcher — the same
  // landing as Return to AI. The control view is dropped first so
  // the top bar stops claiming control the moment we commit to
  // leaving it. If the profile stopped meanwhile the watch
  // session fails and we simply stay out.
  const exitControlView = useCallback(async () => {
    setLive(null);
    try {
      setLive(await adapter.remoteSession(profileId, "watch"));
    } catch {
      // Stay on the idle view.
    }
  }, [adapter, profileId]);

  // Top-bar truth backstop: the player's Controlling badge is
  // driven by the local live session, the takeover card by the
  // polled lease. A release that happens outside this view (an
  // API/admin release, another window) never touches this
  // window's session, so without this the top bar would claim
  // control over a lease that no longer exists until the page is
  // reloaded. When consecutive polls agree there is no lease at
  // all, leave the control view (shouldExitControlView requires
  // two, so one flaky status read cannot kick a real controller).
  const staleExitFiredRef = useRef(false);
  useEffect(() => {
    if (live?.mode !== "control") {
      staleExitFiredRef.current = false;
      return;
    }
    if (!detail || detail.state !== "running" || busy) return;
    if (
      !shouldExitControlView({
        liveMode: live.mode,
        leasePresent: detail.lease != null,
        consecutiveNullLeasePolls: nullLeasePollsRef.current,
      })
    )
      return;
    if (staleExitFiredRef.current) return;
    staleExitFiredRef.current = true;
    void exitControlView();
  }, [live?.mode, detail, busy, exitControlView]);

  const act = async (
    fn: () => Promise<unknown>,
    action = "",
    options?: { reload?: boolean },
  ): Promise<boolean> => {
    setBusy(true);
    setBusyAction(action);
    setError("");
    setNotice("");
    try {
      await fn();
      if (options?.reload !== false) await load();
      await onChanged?.();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : t.actionFailed);
      return false;
    } finally {
      setBusy(false);
      setBusyAction("");
    }
  };

  const startLive = (mode: "watch" | "control") =>
    act(async () => {
      const session = await adapter.remoteSession(profileId, mode);
      setLive(session);
      if (session.mode === "control") toast?.(t.controlAcquired, "info");
    });

  // Restore the live view after a page refresh (or in a pop-out
  // window): a human lease still held on the server means *this*
  // user was controlling — silently re-enter control mode (the
  // server re-issues the session for the same holder; if the
  // lease turns out to be someone else's, the acquire fails and
  // we simply stay out). An explicit ?live= mode (pop-out) wins
  // over the lease guess. Cold mounts only (restoreLiveMode):
  // once a live session has existed in this mount, dropping it is
  // a deliberate exit (Return to AI, Disconnect, lease expiry),
  // and restoring on the still-stale polled lease would re-issue
  // a control session whose issuance re-acquires the lease —
  // silently undoing the release (ADR-0014).
  const liveRestoredRef = useRef(false);
  const hadLiveRef = useRef(false);
  useEffect(() => {
    if (live) hadLiveRef.current = true;
  }, [live]);
  useEffect(() => {
    if (live || !detail) return;
    if (detail.state !== "running") return;
    const wanted =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("live")
        : null;
    const mode = restoreLiveMode({
      wanted,
      leaseHolderType: detail.lease?.holderType,
      hadLiveSession: hadLiveRef.current,
      restoreAttempted: liveRestoredRef.current,
    });
    if (!mode) return;
    liveRestoredRef.current = true;
    void (async () => {
      try {
        const session = await adapter.remoteSession(profileId, mode);
        setLive(session);
      } catch {
        // Not our lease / not running: stay on the idle view.
      }
    })();
  }, [detail, live, adapter, profileId]);

  const skeletonVisible = useDelayedVisible(!detail && !error);
  if (!detail || !form) {
    return (
      <section aria-busy={!error}>
        <span className="sr-only" role="status">
          {error ? "" : t.loading}
        </span>
        {error ? (
          <>
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t.back}
                onClick={onBack}
              >
                <ArrowLeft />
              </Button>
            </div>
            <ErrorRetry
              message={error}
              retryLabel={t.retry}
              onRetry={() => void load()}
            />
          </>
        ) : (
          <DetailSkeleton visible={skeletonVisible} />
        )}
      </section>
    );
  }
  const locked = busy || !hydrated;

  const running = detail.state === "running";
  const origin =
    typeof window !== "undefined" ? window.location.origin : "";
  const cdpEndpoint =
    detail.connection?.cdpEndpoint ?? `${origin}/cdp/${detail.id}`;
  const mcpEndpoint = detail.connection?.mcpEndpoint ?? `${origin}/mcp`;
  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        veltab: {
          type: "http",
          url: mcpEndpoint,
          headers: { Authorization: "Bearer <API_KEY>" },
        },
      },
    },
    null,
    2,
  );
  const lease = detail.lease;

  const base = formFrom(detail);
  const dirty =
    form.displayName.trim() !== base.displayName ||
    form.timezone !== base.timezone ||
    form.language !== base.language ||
    form.proxyTouched ||
    form.tags.join(",") !== base.tags.join(",") ||
    (showPlatform && form.platform !== base.platform) ||
    (showScreen && form.screen !== base.screen) ||
    form.startUrl.trim() !== base.startUrl ||
    (caps.idleAutoSnapshot &&
      (form.idleStopMinutes !== base.idleStopMinutes ||
        form.autoSnapshotHours !== base.autoSnapshotHours));
  const proxyInvalid =
    form.proxyTouched &&
    form.proxyUri.trim() !== "" &&
    !isValidProxy(form.proxyUri.trim());

  const save = (): Promise<boolean> | undefined => {
    if (proxyInvalid) {
      setNotice(t.proxyInvalid);
      return undefined;
    }
    const proxyChanged = form.proxyTouched;
    const wasRunning = running;
    return act(async () => {
      // Send only changed fields. The masked proxy is never sent
      // back: untouched means omitted, cleared means null.
      const body: Parameters<BrowserAdapter["update"]>[1] = {};
      if (form.displayName.trim() !== base.displayName)
        body.displayName = form.displayName.trim();
      if (form.timezone !== base.timezone) body.timezone = form.timezone;
      if (form.language !== base.language) body.language = form.language;
      if (form.proxyTouched)
        body.proxyUri = form.proxyUri.trim() ? form.proxyUri.trim() : null;
      if (form.tags.join(",") !== base.tags.join(",")) body.tags = form.tags;
      if (showPlatform && form.platform !== base.platform)
        body.platform = form.platform;
      if (showScreen && form.screen !== base.screen) body.screen = form.screen;
      if (form.startUrl.trim() !== base.startUrl)
        body.startUrl = form.startUrl.trim() ? form.startUrl.trim() : null;
      if (caps.idleAutoSnapshot) {
        if (form.idleStopMinutes !== base.idleStopMinutes)
          body.idleStopMinutes = form.idleStopMinutes.trim()
            ? Number(form.idleStopMinutes)
            : null;
        if (form.autoSnapshotHours !== base.autoSnapshotHours)
          body.autoSnapshotHours = form.autoSnapshotHours.trim()
            ? Number(form.autoSnapshotHours)
            : null;
      }
      await adapter.update(profileId, body);
      await load(true);
      setNotice(
        wasRunning && proxyChanged ? t.proxyAppliesNextStart : t.saved,
      );
      toast?.(t.saved, "success");
    });
  };

  const saveAndRestart = async () => {
    const ok = await save();
    if (!ok) return;
    await act(async () => {
      await adapter.stop(profileId);
      await adapter.start(profileId);
    });
  };

  const releaseLease = () =>
    act(async () => {
      stopRemoteHeartbeat(profileId);
      await adapter.lease(profileId, "release");
      const next = await adapter.get(profileId);
      setDetail(next);
      // Release only works for the holder; if a lease is still
      // there it belongs to someone else and expires on its own.
      if (next.lease && next.lease.holderType !== "unknown") {
        setNotice(t.leaseStillHeld);
        return;
      }
      // The lease is gone: an embedded control view must not keep
      // claiming control from its stale session snapshot (the
      // card above reads the polled lease and already shows it
      // free — the player's top bar read the session and did
      // not). Land on watch, exactly like Return to AI.
      if (live?.mode === "control") await exitControlView();
    });

  const migrateTarget =
    detail.backend === "cloudflare-containers" || detail.backend === "containers"
      ? "node"
      : "containers";

  return (
    <section aria-busy={!hydrated}>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={t.back}
          onClick={onBack}
        >
          <ArrowLeft />
        </Button>
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="truncate font-mono text-xl font-semibold leading-tight">
              {detail.displayName}
            </h1>
            <StatusPill t={t} profile={detail} />
            <ResidentPill t={t} profile={detail} />
          </div>
          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
            id: {detail.id}
            {detail.seed != null && ` · seed: ${detail.seed}`} ·{" "}
            {detail.timezone} · {detail.language}
            {!hydrated && !error && (
              <Loader2
                aria-label={t.loading}
                className="ml-2 inline size-3 animate-spin align-[-1px] text-muted-foreground"
              />
            )}
          </p>
        </div>
        <span className="flex-1" />
        {running ? (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={locked}
              onClick={() => void startLive("watch")}
            >
              <Eye /> {t.watch}
            </Button>
            {canOperate && (
              <Button
                type="button"
                disabled={locked}
                onClick={() => void startLive("control")}
              >
                <Hand /> {t.takeover}
              </Button>
            )}
            {canOperate && (
              <Button
                type="button"
                variant="outline"
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                disabled={locked}
                onClick={() =>
                  void act(async () => {
                    setLive(null);
                    await adapter.stop(profileId);
                  }, "stop")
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
          canOperate && (
            <Button
              type="button"
              disabled={locked || detail.state === "starting"}
              onClick={() =>
                void act(() => adapter.start(profileId), "start")
              }
            >
              {busyAction === "start" ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Play />
              )}
              {busyAction === "start" ? t.startingLabel : t.start}
            </Button>
          )
        )}
      </div>

      {error && (
        <div className="mb-4">
          <ErrorRetry message={error} retryLabel={t.retry} onRetry={load} />
        </div>
      )}
      {notice && (
        <p className="mb-4 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[13px]">
          {notice}
        </p>
      )}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-4">
          <Card className="gap-0 overflow-hidden p-0">
            <div className="flex items-end gap-3 border-b border-border px-3 pt-2.5">
              <span className="flex gap-1.5 pb-2.5" aria-hidden>
                <i className="size-2.5 rounded-full bg-muted-foreground/40" />
                <i className="size-2.5 rounded-full bg-muted-foreground/40" />
                <i className="size-2.5 rounded-full bg-muted-foreground/40" />
              </span>
              <span className="flex max-w-56 items-center gap-2 rounded-t-lg border border-b-0 border-border bg-muted/40 px-3 py-1.5 text-[13px]">
                <span
                  aria-hidden
                  className={
                    running
                      ? "size-1.5 shrink-0 rounded-full bg-[var(--vt-status-running)]"
                      : "size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
                  }
                />
                <span className="truncate">{detail.displayName}</span>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
              <span className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-1.5 font-mono text-xs text-muted-foreground">
                <Lock className="size-3.5 shrink-0 text-[var(--vt-status-running)]" />
                <span className="truncate">
                  {detail.proxyHost ?? t.direct} · {detail.timezone} ·{" "}
                  {detail.language}
                </span>
              </span>
              {running && live && (
                <div className="flex items-center gap-2">
                  {live.mode === "watch" && canOperate ? (
                    <Button
                      type="button"
                      size="sm"
                      className="max-sm:min-h-9"
                      disabled={locked}
                      onClick={() => void startLive("control")}
                    >
                      <Hand /> {t.takeover}
                    </Button>
                  ) : live.mode === "control" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="max-sm:min-h-9"
                      disabled={locked}
                      onClick={() =>
                        void act(async () => {
                          // Drop the control view first: the
                          // countdown and the player stop the
                          // moment the user commits to releasing,
                          // instead of running on through the
                          // release + watch-session round trips.
                          setLive(null);
                          await adapter.lease(profileId, "release");
                          setLive(
                            await adapter.remoteSession(profileId, "watch"),
                          );
                        })
                      }
                    >
                      {t.returnToAi}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="max-sm:min-h-9"
                    onClick={() => {
                      // Pop out into a new console tab that
                      // restores this live mode itself (?live=):
                      // the raw KasmVNC page is never opened
                      // standalone (it used to land on a blank /
                      // native-UI page), the player shell is the
                      // only remote UI everywhere.
                      const popup = window.open(
                        `${window.location.pathname}?live=${live.mode}`,
                        "_blank",
                      );
                      if (popup) setLive(null);
                    }}
                  >
                    {t.popOut}
                  </Button>
                </div>
              )}
            </div>
            {running && live ? (
              <div className="h-[520px] w-full">
                <RemotePlayer
                  key={`${live.mode}:${live.wsUrl}`}
                  adapter={adapter}
                  profileId={profileId}
                  locale={locale}
                  session={live}
                  leaseExpiresAt={leaseExpiresAt}
                  viewerCount={detail.viewerCount ?? null}
                  heldBySelf={
                    live.mode === "watch" && lease?.heldBySelf === true
                  }
                  heldByOther={
                    live.mode === "watch" &&
                    lease?.holderType === "human" &&
                    lease?.heldBySelf !== true
                  }
                  onTakeOverHere={
                    canOperate
                      ? () => void startLive("control")
                      : undefined
                  }
                  onDisconnect={() => setLive(null)}
                  onReconnectSession={async () => {
                    const session = await adapter.remoteSession(
                      profileId,
                      live.mode,
                    );
                    setLive(session);
                    return session;
                  }}
                  onLeaseExpired={() => {
                    void act(async () => {
                      setLive(null);
                      await adapter.lease(profileId, "release");
                      setLive(
                        await adapter.remoteSession(profileId, "watch"),
                      );
                      setNotice(t.playerLeaseExpired);
                    });
                  }}
                />
              </div>
            ) : (
              <div className="relative flex min-h-72 flex-col items-center justify-center gap-2.5 px-6 py-10 text-center">
                {running && (
                  <Badge variant="secondary">{t.runningReadyHint}</Badge>
                )}
                <Monitor className="size-8 text-muted-foreground" />
                <p className="text-[15px] font-medium">{t.remoteTitle}</p>
                <p className="max-w-md text-[13px] text-muted-foreground">
                  {running ? t.remoteRunning : t.remoteStopped}
                </p>
                {running ? (
                  <div className="mt-2 flex flex-wrap justify-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={locked}
                      onClick={() => void startLive("watch")}
                    >
                      <Eye /> {t.watch}
                    </Button>
                    {canOperate && (
                      <Button
                        type="button"
                        disabled={locked}
                        onClick={() => void startLive("control")}
                      >
                        <Hand /> {t.takeover}
                      </Button>
                    )}
                  </div>
                ) : (
                  canOperate && (
                    <Button
                      type="button"
                      className="mt-2"
                      disabled={locked || detail.state === "starting"}
                      onClick={() =>
                        void act(() => adapter.start(profileId), "start")
                      }
                    >
                      <Play /> {t.start}
                    </Button>
                  )
                )}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldCheck className="size-4 text-primary" />
                {t.envSelfcheckTitle}
              </CardTitle>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={locked}
                  onClick={() =>
                    void act(async () => {
                      setProxyResult(await adapter.proxyCheck(profileId));
                    })
                  }
                >
                  {t.checkProxy}
                </Button>
                {canOperate && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={locked}
                    onClick={() =>
                      void act(async () => {
                        const res = await adapter.calibrate(profileId);
                        if (res.geo) setProxyResult({ ok: true, geo: res.geo });
                        setNotice(
                          res.changed
                            ? t.calibratedChanged
                            : t.calibratedUnchanged,
                        );
                      })
                    }
                  >
                    {t.calibrateTzLang}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  disabled={!running || locked}
                  onClick={() =>
                    void act(async () => {
                      const res = await adapter.selfcheck(profileId);
                      setSelfcheck(res.checks ?? []);
                    })
                  }
                >
                  {t.fingerprintSelfcheck}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {!running && (
                <p className="text-[13px] text-muted-foreground">
                  {t.startForEnvCheckHint}
                </p>
              )}
              {proxyResult && (
                <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5 font-mono text-xs">
                  {proxyResult.ok && proxyResult.geo ? (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <Badge>OK</Badge>
                      <span>IP: {proxyResult.geo.ip}</span>
                      {proxyResult.geo.country && (
                        <span>
                          {proxyResult.geo.country}
                          {proxyResult.geo.city
                            ? ` · ${proxyResult.geo.city}`
                            : ""}
                        </span>
                      )}
                      {proxyResult.geo.timezone && (
                        <span>TZ: {proxyResult.geo.timezone}</span>
                      )}
                      {proxyResult.latencyMs !== undefined && (
                        <span>{proxyResult.latencyMs}ms</span>
                      )}
                    </div>
                  ) : (
                    <span className="text-destructive">
                      {proxyResult.error ?? t.proxyCheckFailed}
                    </span>
                  )}
                </div>
              )}
              {selfcheck && selfcheck.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {selfcheck.map((item) => (
                    <div
                      key={item.name}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-muted/40"
                    >
                      <span className="font-mono font-medium">{item.name}</span>
                      <span className="min-w-0 flex-1 truncate text-right font-mono text-muted-foreground">
                        {item.detail}
                      </span>
                      <Badge
                        variant={
                          item.status === "pass"
                            ? "default"
                            : item.status === "fail"
                              ? "destructive"
                              : "secondary"
                        }
                      >
                        {item.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t.browserSettings}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3.5">
              {running && (
                <p className="text-[13px] text-muted-foreground">
                  {t.stopFirstHint}
                </p>
              )}
              <div className="grid gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="detail-name">{t.name}</Label>
                  <Input
                    id="detail-name"
                    value={form.displayName}
                    disabled={!canOperate || !hydrated}
                    onChange={(e) =>
                      setForm({ ...form, displayName: e.target.value })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>{t.tags}</Label>
                  <TagInput
                    value={form.tags}
                    disabled={!canOperate || !hydrated}
                    locale={locale}
                    placeholder={t.tagsHint}
                    onChange={(tags) => setForm({ ...form, tags })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>{t.timezone}</Label>
                  <TimezoneSelect
                    locale={locale}
                    disabled={running || !canOperate || !hydrated}
                    value={form.timezone}
                    onChange={(timezone) => setForm({ ...form, timezone })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>{t.language}</Label>
                  <LanguageSelect
                    locale={locale}
                    disabled={running || !canOperate || !hydrated}
                    value={form.language}
                    onChange={(language) => setForm({ ...form, language })}
                  />
                </div>
                {showPlatform && (
                  <div className="space-y-1.5">
                    <Label>{t.platformLabel}</Label>
                    <Select
                      value={form.platform}
                      disabled={running || !canOperate || !hydrated}
                      onValueChange={(platform) =>
                        setForm({ ...form, platform })
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="windows">Windows</SelectItem>
                        <SelectItem value="macos">macOS</SelectItem>
                        <SelectItem value="linux">Linux</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
                {showScreen && (
                  <div className="space-y-1.5">
                    <Label>{t.screenLabel}</Label>
                    <Select
                      value={form.screen}
                      disabled={running || !canOperate || !hydrated}
                      onValueChange={(screen) =>
                        setForm({ ...form, screen })
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[...new Set([form.screen, ...SCREEN_OPTIONS])].map(
                          (value) => (
                            <SelectItem key={value} value={value}>
                              {screenLabel(value)}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="detail-proxy">{t.proxy}</Label>
                  <Input
                    id="detail-proxy"
                    className="font-mono text-xs"
                    disabled={
                      (running && !caps.proxyWhileRunning) ||
                      !canOperate ||
                      !hydrated
                    }
                    placeholder={t.proxyPlaceholder}
                    aria-invalid={proxyInvalid || undefined}
                    value={form.proxyUri}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        proxyUri: e.target.value,
                        proxyTouched: true,
                      })
                    }
                  />
                  {proxyInvalid ? (
                    <p className="text-xs text-destructive">{t.proxyInvalid}</p>
                  ) : running && caps.proxyWhileRunning ? (
                    <p className="text-xs text-muted-foreground">
                      {t.proxyAppliesNextStart}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {t.proxyHint}
                    </p>
                  )}
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="detail-start-url">{t.startUrl}</Label>
                  <Input
                    id="detail-start-url"
                    className="font-mono text-xs"
                    placeholder="https://example.com"
                    disabled={!canOperate || !hydrated}
                    value={form.startUrl}
                    onChange={(e) =>
                      setForm({ ...form, startUrl: e.target.value })
                    }
                  />
                </div>
                {caps.idleAutoSnapshot && (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="detail-idle">{t.idleStopMinutes}</Label>
                      <Input
                        id="detail-idle"
                        type="number"
                        min={0}
                        max={1440}
                        disabled={!canOperate || !hydrated}
                        value={form.idleStopMinutes}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            idleStopMinutes: e.target.value,
                          })
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="detail-auto-snapshot">
                        {t.autoSnapshotHours}
                      </Label>
                      <Input
                        id="detail-auto-snapshot"
                        type="number"
                        min={0}
                        max={720}
                        disabled={!canOperate || !hydrated}
                        value={form.autoSnapshotHours}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            autoSnapshotHours: e.target.value,
                          })
                        }
                      />
                    </div>
                  </>
                )}
              </div>
              <Separator />
              <div className="flex flex-wrap items-center gap-2">
                {canOperate && (
                  <Button
                    type="button"
                    disabled={
                      locked || !dirty || proxyInvalid || !form.displayName.trim()
                    }
                    onClick={() => void save()}
                  >
                    {t.save}
                  </Button>
                )}
                {running && caps.proxyWhileRunning && canOperate && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={
                      locked || !dirty || proxyInvalid || !form.displayName.trim()
                    }
                    onClick={() => void saveAndRestart()}
                  >
                    {t.saveAndRestart}
                  </Button>
                )}
                {dirty && canOperate && (
                  <>
                    <span className="text-xs text-muted-foreground">
                      {t.unsavedChanges}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={locked}
                      onClick={() => setForm(formFrom(detail))}
                    >
                      {t.discardChanges}
                    </Button>
                  </>
                )}
                <span className="flex-1" />
                <Button
                  type="button"
                  variant="outline"
                  disabled={locked}
                  onClick={() => setSnapshotsOpen(true)}
                >
                  <Camera /> {t.snapshots}
                </Button>
                {canOperate && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={locked}
                    onClick={() =>
                      void act(
                        () => adapter.clone(profileId),
                        "clone",
                      ).then((ok) => {
                        if (ok) toast?.(t.cloned, "success");
                      })
                    }
                  >
                    <Copy /> {t.clone}
                  </Button>
                )}
                {canOperate && caps.migrate && adapter.migrate && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={locked || running}
                    onClick={() => setConfirmMigrate(true)}
                  >
                    {migrateTarget === "node"
                      ? t.migrateToNode
                      : t.migrateToCloud}
                  </Button>
                )}
                {canOperate && (
                  <Button
                    type="button"
                    variant="outline"
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                    disabled={locked || running}
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 />
                    {busyAction === "delete" ? t.deleting : t.delete}
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          <ExtensionsCard
            adapter={adapter}
            locale={locale}
            id={profileId}
            canOperate={canOperate}
            toast={toast}
          />
          <LogsDiskCard
            adapter={adapter}
            locale={locale}
            id={profileId}
            canOperate={canOperate}
            toast={toast}
          />

          <ConfirmDialog
            open={confirmMigrate}
            title={
              migrateTarget === "node"
                ? t.migrateConfirmNode
                : t.migrateConfirmCloud
            }
            confirmLabel={t.migrate}
            cancelLabel={t.cancel}
            destructive={false}
            busy={busy}
            onClose={() => setConfirmMigrate(false)}
            onConfirm={() => {
              setConfirmMigrate(false);
              void act(() => adapter.migrate!(profileId, migrateTarget));
            }}
          />
          <ConfirmDialog
            open={confirmDelete}
            title={t.confirmDeleteProfile(detail.displayName)}
            description={t.deleteProfileBody}
            confirmLabel={busyAction === "delete" ? t.deleting : t.delete}
            cancelLabel={t.cancel}
            busy={busy}
            onClose={() => setConfirmDelete(false)}
            onConfirm={() => {
              void act(
                async () => {
                  await adapter.remove(profileId);
                  onBack();
                },
                "delete",
                { reload: false },
              ).then((ok) => {
                if (ok) setConfirmDelete(false);
              });
            }}
          />
        </div>

        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-base">{t.takeoverLease}</CardTitle>
              {lease && lease.holderType !== "unknown" && (
                <span
                  aria-hidden
                  className="size-2 rounded-full bg-[var(--vt-status-running)]"
                />
              )}
            </CardHeader>
            <CardContent className="space-y-2.5">
              {!lease ? (
                <>
                  <p className="text-[13px] text-muted-foreground">
                    {t.leaseNone}
                  </p>
                  {running && canOperate && (
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full"
                      disabled={locked}
                      onClick={() =>
                        window.open(
                          `${window.location.pathname}?live=control`,
                          "_blank",
                        )
                      }
                    >
                      <Hand /> {t.takeover}
                    </Button>
                  )}
                </>
              ) : lease.holderType === "unknown" ? (
                <p className="text-[13px] text-muted-foreground">
                  {t.leaseUnknown}
                </p>
              ) : (
                <>
                  {leaseExpiresAt && (
                    <LeaseCountdown
                      expiresAt={leaseExpiresAt}
                      format={t.leaseLeft}
                    />
                  )}
                  <p className="text-[13px] text-muted-foreground">
                    {lease.holder
                      ? t.humanHolder(lease.holder)
                      : t.leaseHeld}
                    {leaseExpiresAt &&
                      ` ${t.leaseExpiresAt(formatDate(leaseExpiresAt))}`}
                  </p>
                  {canOperate && (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        className="w-full"
                        disabled={locked}
                        onClick={() => void releaseLease()}
                      >
                        {t.releaseControl}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="w-full"
                        disabled={locked}
                        onClick={() =>
                          void act(async () => {
                            await adapter.lease(profileId, "acquire", true);
                            window.open(
                              `${window.location.pathname}?live=control`,
                              "_blank",
                            );
                          })
                        }
                      >
                        <Hand /> {t.forceTakeover}
                      </Button>
                    </>
                  )}
                </>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t.connection}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {(
                [
                  [t.cdpEndpoint, cdpEndpoint],
                  [t.mcpEndpoint, mcpEndpoint],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-muted-foreground">
                      {label}
                    </p>
                    <CopyButton t={t} value={value} link />
                  </div>
                  <code className="block rounded-lg border border-border bg-muted/30 px-2.5 py-2 font-mono text-[11px] break-all whitespace-pre-wrap">
                    {value}
                  </code>
                </div>
              ))}
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px] text-muted-foreground">
                    {t.mcpTitle}
                  </p>
                  <CopyButton t={t} value={mcpConfig} link />
                </div>
                <p className="text-xs text-muted-foreground">{t.mcpHint}</p>
                <code className="block overflow-x-auto rounded-lg border border-border bg-muted/30 px-2.5 py-2 font-mono text-[11px] whitespace-pre">
                  {mcpConfig}
                </code>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t.statusInfo}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="divide-y divide-border text-xs">
                {(
                  [
                    [t.proxy, detail.proxyHost ?? t.direct],
                    ...(detail.region
                      ? [[t.regionLabel, detail.region] as const]
                      : []),
                    [t.timezone, detail.timezone],
                    [t.language, detail.language],
                    ...(detail.platform
                      ? [
                          [
                            t.platformLabel,
                            platformLabel(detail.platform) ?? detail.platform,
                          ] as const,
                        ]
                      : []),
                    ...(chromeVersionLabel(detail.chromeVersion)
                      ? [
                          [
                            "Chrome",
                            chromeVersionLabel(detail.chromeVersion),
                          ] as const,
                        ]
                      : []),
                    ...(engineLabel(detail.engine)
                      ? [
                          [
                            t.engine,
                            engineLabel(detail.engine),
                          ] as const,
                        ]
                      : []),
                    ...(detail.screen
                      ? [[t.screenLabel, screenLabel(detail.screen)] as const]
                      : []),
                    [t.backend, backendLabel(t, detail.backend)],
                    [t.controller, controllerLabel(t, detail.controller)],
                    [
                      t.viewers,
                      detail.viewerCount == null
                        ? "—"
                        : String(detail.viewerCount),
                    ],
                    [t.createdAt, formatDate(detail.createdAt)],
                  ] as const
                ).map(([label, value]) => (
                  <div
                    key={label}
                    className="flex items-baseline justify-between gap-4 py-2"
                  >
                    <dt className="shrink-0 text-muted-foreground">{label}</dt>
                    <dd className="min-w-0 text-right font-mono text-xs break-all tabular-nums">
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
              {caps.resident && (
                <>
                  <Separator className="my-3" />
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <Label htmlFor="detail-resident">{t.resident}</Label>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {t.residentHint}
                      </p>
                    </div>
                    <Switch
                      id="detail-resident"
                      checked={Boolean(detail.resident)}
                      disabled={!canOperate || locked}
                      onCheckedChange={(checked) =>
                        void act(() =>
                          adapter.update(profileId, { resident: checked }),
                        )
                      }
                    />
                  </div>
                </>
              )}
              {caps.cameraPassthrough && (
                <>
                  <Separator className="my-3" />
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <Label htmlFor="detail-camera">{t.cameraPassthrough}</Label>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {t.cameraPassthroughHint}
                      </p>
                    </div>
                    <Switch
                      id="detail-camera"
                      checked={Boolean(detail.cameraPassthrough)}
                      disabled={!canOperate || locked}
                      onCheckedChange={(checked) =>
                        void act(() =>
                          adapter.update(profileId, {
                            cameraPassthrough: checked,
                          }),
                        )
                      }
                    />
                  </div>
                </>
              )}
              {caps.vault && adapter.listVaultEntries && (
                <>
                  <Separator className="my-3" />
                  <div>
                    <Label>{t.vaultCredentials}</Label>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {t.vaultCredentialsHint}
                    </p>
                    <div className="mt-1">
                      <VaultCredentials
                        adapter={adapter}
                        profileId={profileId}
                        t={t}
                      />
                    </div>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {snapshotsOpen && (
        <SnapshotsDialog
          adapter={adapter}
          locale={locale}
          profileId={profileId}
          profileName={detail.displayName}
          canOperate={canOperate}
          toast={toast}
          onClose={() => setSnapshotsOpen(false)}
          onChanged={load}
        />
      )}
    </section>
  );
}
