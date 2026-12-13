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
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BrowserAdapter,
  BrowserProfile,
  ProxyCheckResult,
  SelfcheckItem,
} from "./adapter";
import {
  backendLabel,
  controllerLabel,
  CopyButton,
  ErrorRetry,
  formatDate,
  ListSkeleton,
  openRemoteWindow,
  platformLabel,
  SCREEN_OPTIONS,
  screenLabel,
  StatusPill,
} from "./browser-shared";
import { ConfirmDialog } from "./confirm-dialog";
import { TagInput } from "./form-controls";
import { messages, type Locale } from "./i18n/index";
import { LanguageSelect, TimezoneSelect } from "./locale-select";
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
    timezone: profile.timezone,
    language: profile.language,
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
    }
  }, [adapter, id, t]);
  useEffect(() => {
    void load();
  }, [load]);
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
          {canOperate && (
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
        <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-muted/30 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">
          {logs || t.noLogs}
        </pre>
      </CardContent>
    </Card>
  );
}

export function BrowserDetail({
  adapter,
  locale,
  profileId,
  canOperate = true,
  toast,
  onBack,
  onChanged,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  profileId: string;
  canOperate?: boolean;
  toast?: ToastFn;
  onBack: () => void;
  onChanged?: () => Promise<void> | void;
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const [detail, setDetail] = useState<BrowserProfile | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmMigrate, setConfirmMigrate] = useState(false);
  const [live, setLive] = useState<{
    mode: "watch" | "control";
    url: string;
  } | null>(null);
  const [selfcheck, setSelfcheck] = useState<SelfcheckItem[] | null>(null);
  const [proxyResult, setProxyResult] = useState<ProxyCheckResult | null>(
    null,
  );
  const [now, setNow] = useState(() => Date.now());
  // Settings form; initialized once per browser so polling the
  // detail never clobbers edits in progress.
  const [form, setForm] = useState<SettingsForm | null>(null);

  const load = useCallback(
    async (resetForm = false) => {
      try {
        const next = await adapter.get(profileId);
        setDetail(next);
        setError("");
        setForm((current) =>
          resetForm || !current ? formFrom(next) : current,
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : t.loadFailed);
      }
    },
    [adapter, profileId, t],
  );

  useEffect(() => {
    setDetail(null);
    setForm(null);
    setLive(null);
    void load();
    const timer = setInterval(() => void load(), 15000);
    return () => clearInterval(timer);
  }, [load]);

  const leaseExpiresAt = detail?.lease?.expiresAt ?? null;
  useEffect(() => {
    if (!leaseExpiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [leaseExpiresAt]);

  // Keep human control lease alive while embedded control is open.
  useEffect(() => {
    if (live?.mode !== "control") return;
    const timer = setInterval(() => {
      void adapter.lease(profileId, "heartbeat").catch(() => {});
    }, 2 * 60 * 1000);
    return () => clearInterval(timer);
  }, [live?.mode, adapter, profileId]);

  const act = async (fn: () => Promise<unknown>, action = "") => {
    setBusy(true);
    setBusyAction(action);
    setError("");
    setNotice("");
    try {
      await fn();
      await load();
      await onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : t.actionFailed);
    } finally {
      setBusy(false);
      setBusyAction("");
    }
  };

  const startLive = (mode: "watch" | "control") =>
    act(async () => {
      const { url } = await adapter.remoteUrl(profileId, mode);
      setLive({ mode, url });
      if (mode === "control") toast?.(t.controlAcquired, "info");
    });

  if (!detail || !form) {
    return (
      <section>
        <Button
          type="button"
          variant="ghost"
          className="mb-5"
          onClick={onBack}
        >
          <ArrowLeft /> {t.back}
        </Button>
        {error ? (
          <ErrorRetry message={error} retryLabel={t.retry} onRetry={load} />
        ) : (
          <ListSkeleton rows={4} />
        )}
      </section>
    );
  }

  const running = detail.state === "running";
  const origin = window.location.origin;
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
  const leaseMsLeft = leaseExpiresAt
    ? Math.max(0, new Date(leaseExpiresAt).getTime() - now)
    : null;
  const leaseClock =
    leaseMsLeft === null
      ? null
      : `${String(Math.floor(leaseMsLeft / 60000)).padStart(2, "0")}:${String(
          Math.floor((leaseMsLeft % 60000) / 1000),
        ).padStart(2, "0")}`;

  const base = formFrom(detail);
  const dirty =
    form.displayName.trim() !== base.displayName ||
    form.timezone !== base.timezone ||
    form.language !== base.language ||
    form.proxyTouched ||
    form.tags.join(",") !== base.tags.join(",") ||
    (caps.platformScreen &&
      (form.platform !== base.platform || form.screen !== base.screen)) ||
    form.startUrl.trim() !== base.startUrl ||
    (caps.idleAutoSnapshot &&
      (form.idleStopMinutes !== base.idleStopMinutes ||
        form.autoSnapshotHours !== base.autoSnapshotHours));

  const save = () =>
    act(async () => {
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
      if (caps.platformScreen) {
        if (form.platform !== base.platform) body.platform = form.platform;
        if (form.screen !== base.screen) body.screen = form.screen;
      }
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
      setNotice(t.saved);
      toast?.(t.saved, "success");
    });

  const releaseLease = () =>
    act(async () => {
      await adapter.lease(profileId, "release");
      const next = await adapter.get(profileId);
      setDetail(next);
      // Release only works for the holder; if a lease is still
      // there it belongs to someone else and expires on its own.
      if (next.lease && next.lease.holderType !== "unknown")
        setNotice(t.leaseStillHeld);
    });

  const migrateTarget =
    detail.backend === "cloudflare-containers" || detail.backend === "containers"
      ? "node"
      : "containers";

  return (
    <section>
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
          </div>
          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
            id: {detail.id}
            {detail.seed != null && ` · seed: ${detail.seed}`} ·{" "}
            {detail.timezone} · {detail.language}
          </p>
        </div>
        <span className="flex-1" />
        {running ? (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void startLive("watch")}
            >
              <Eye /> {t.watch}
            </Button>
            {canOperate && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => void startLive("control")}
              >
                <Hand /> {t.takeover}
              </Button>
            )}
            {canOperate && (
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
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
              disabled={busy || detail.state === "starting"}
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
                  <Badge
                    variant={live.mode === "control" ? "default" : "secondary"}
                  >
                    {live.mode === "control"
                      ? t.controllingBadge(leaseClock || undefined)
                      : t.watchingReadOnly}
                  </Badge>
                  {live.mode === "watch" && canOperate ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => void startLive("control")}
                    >
                      <Hand /> {t.takeover}
                    </Button>
                  ) : live.mode === "control" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await adapter.lease(profileId, "release");
                          const { url } = await adapter.remoteUrl(
                            profileId,
                            "watch",
                          );
                          setLive({ mode: "watch", url });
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
                    onClick={() => window.open(live.url, "_blank")}
                  >
                    {t.popOut}
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t.disconnectView}
                    onClick={() => setLive(null)}
                  >
                    <X />
                  </Button>
                </div>
              )}
            </div>
            {running && live ? (
              <iframe
                key={live.url}
                src={live.url}
                title={detail.displayName}
                className="h-[520px] w-full border-0 bg-black"
                allow="clipboard-read; clipboard-write"
              />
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
                      disabled={busy}
                      onClick={() => void startLive("watch")}
                    >
                      <Eye /> {t.watch}
                    </Button>
                    {canOperate && (
                      <Button
                        type="button"
                        disabled={busy}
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
                      disabled={busy || detail.state === "starting"}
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
                  disabled={busy}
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
                    disabled={busy}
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
                  disabled={!running || busy}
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
                    disabled={!canOperate}
                    onChange={(e) =>
                      setForm({ ...form, displayName: e.target.value })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>{t.tags}</Label>
                  <TagInput
                    value={form.tags}
                    disabled={!canOperate}
                    locale={locale}
                    placeholder={t.tagsHint}
                    onChange={(tags) => setForm({ ...form, tags })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>{t.timezone}</Label>
                  <TimezoneSelect
                    locale={locale}
                    disabled={running || !canOperate}
                    value={form.timezone}
                    onChange={(timezone) => setForm({ ...form, timezone })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>{t.language}</Label>
                  <LanguageSelect
                    locale={locale}
                    disabled={running || !canOperate}
                    value={form.language}
                    onChange={(language) => setForm({ ...form, language })}
                  />
                </div>
                {caps.platformScreen && (
                  <>
                    <div className="space-y-1.5">
                      <Label>{t.platformLabel}</Label>
                      <Select
                        value={form.platform}
                        disabled={running || !canOperate}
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
                    <div className="space-y-1.5">
                      <Label>{t.screenLabel}</Label>
                      <Select
                        value={form.screen}
                        disabled={running || !canOperate}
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
                  </>
                )}
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="detail-proxy">{t.proxy}</Label>
                  <Input
                    id="detail-proxy"
                    className="font-mono text-xs"
                    disabled={running || !canOperate}
                    placeholder={t.proxyPlaceholder}
                    value={form.proxyUri}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        proxyUri: e.target.value,
                        proxyTouched: true,
                      })
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    {t.proxyHint}
                  </p>
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="detail-start-url">{t.startUrl}</Label>
                  <Input
                    id="detail-start-url"
                    className="font-mono text-xs"
                    placeholder="https://example.com"
                    disabled={!canOperate}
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
                        disabled={!canOperate}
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
                        disabled={!canOperate}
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
                    disabled={busy || !dirty || !form.displayName.trim()}
                    onClick={() => void save()}
                  >
                    {t.save}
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
                      disabled={busy}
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
                  disabled={busy}
                  onClick={() => setSnapshotsOpen(true)}
                >
                  <Camera /> {t.snapshots}
                </Button>
                {canOperate && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => adapter.clone(profileId),
                        "clone",
                      ).then(() => toast?.(t.cloned, "success"))
                    }
                  >
                    <Copy /> {t.clone}
                  </Button>
                )}
                {canOperate && caps.migrate && adapter.migrate && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || running}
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
                    variant="destructive"
                    disabled={busy || running}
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
              ).then(() => setConfirmDelete(false));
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
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          openRemoteWindow(adapter, profileId, "control"),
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
                  {leaseClock && (
                    <p className="font-mono text-[28px] font-semibold leading-none tabular-nums">
                      {t.leaseLeft(leaseClock)}
                    </p>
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
                        disabled={busy}
                        onClick={() => void releaseLease()}
                      >
                        {t.releaseControl}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="w-full"
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await adapter.lease(profileId, "acquire", true);
                            await openRemoteWindow(
                              adapter,
                              profileId,
                              "control",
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
                    ...(detail.chromeVersion
                      ? [["Chrome", detail.chromeVersion] as const]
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
