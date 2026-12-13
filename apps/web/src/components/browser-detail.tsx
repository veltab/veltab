import {
  ArrowLeft,
  Camera,
  Check,
  Copy,
  ExternalLink,
  Eye,
  Hand,
  HardDrive,
  Lock,
  Monitor,
  Play,
  Puzzle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { LanguageSelect, TimezoneSelect } from "@veltab/console/locale-select";
import { api, type Profile } from "@/lib/api";
import { messages, type Locale } from "@veltab/console/i18n";

export interface ToastFn {
  (message: string, severity?: "success" | "error" | "info"): void;
}

function CopyBtn({ value, locale }: { value: string; locale: Locale }) {
  const t = messages(locale);
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="vt-btn vt-btn-outline h-8 px-2.5 text-xs"
      onClick={() => {
        void navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-teal-400" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? t.copied : t.copy}
    </button>
  );
}

export function BrowserDetail({
  profile,
  canOperate,
  locale,
  toast,
  onBack,
  onChanged,
}: {
  profile: Profile;
  canOperate: boolean;
  locale: Locale;
  toast: ToastFn;
  onBack: () => void;
  onChanged: () => Promise<void>;
}) {
  const t = messages(locale);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<{ mode: "watch" | "control"; url: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [tab, setTab] = useState<"settings" | "snapshots" | "extensions" | "logs" | "connect">("settings");

  // Edit form
  const [name, setName] = useState(profile.name);
  const [timezone, setTimezone] = useState(profile.timezone);
  const [lang, setLang] = useState(profile.lang);
  const [proxy, setProxy] = useState(profile.proxy ?? "");
  const [proxyTouched, setProxyTouched] = useState(false);
  const [startUrl, setStartUrl] = useState(profile.startUrl ?? "");
  const [tags, setTags] = useState((profile.tags ?? []).join(", "));

  // Diagnostics
  const [selfcheck, setSelfcheck] = useState<{ name: string; status: string; detail: string }[] | null>(null);
  const [proxyRes, setProxyRes] = useState<{
    ok: boolean;
    latencyMs?: number;
    error?: string;
    geo?: { ip?: string; country?: string; city?: string; timezone?: string; lang?: string };
  } | null>(null);

  // Snapshots / Extensions / Logs / Disk
  const [snapshots, setSnapshots] = useState<{ name: string; size: number; createdAt: string }[]>([]);
  const [snapLabel, setSnapLabel] = useState("");
  const [extensions, setExtensions] = useState<string[]>(profile.extensions ?? []);
  const extFileRef = useRef<HTMLInputElement>(null);
  const [logs, setLogs] = useState("");
  const [disk, setDisk] = useState<{ totalMb: number; cacheMb: number } | null>(null);
  const [confirm, setConfirm] = useState<
    | { kind: "restore-snapshot"; name: string }
    | { kind: "delete-snapshot"; name: string }
    | { kind: "delete-extension"; name: string }
    | null
  >(null);

  useEffect(() => {
    setName(profile.name);
    setTimezone(profile.timezone);
    setLang(profile.lang);
    setStartUrl(profile.startUrl ?? "");
    setTags((profile.tags ?? []).join(", "));
    setExtensions(profile.extensions ?? []);
    if (!proxyTouched) setProxy(profile.proxy ?? "");
  }, [profile, proxyTouched]);

  useEffect(() => {
    if (!profile.leaseExpiresAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [profile.leaseExpiresAt]);

  // Keep human lease alive while embedded control view is open
  useEffect(() => {
    if (live?.mode !== "control") return;
    const t = setInterval(() => {
      void api.lease(profile.id, "heartbeat").catch(() => {});
    }, 2 * 60 * 1000);
    return () => clearInterval(t);
  }, [live?.mode, profile.id]);

  const loadSnapshots = useCallback(async () => {
    try {
      const res = await api.snapshots(profile.id);
      setSnapshots(res.snapshots ?? []);
    } catch {
      /* ignore */
    }
  }, [profile.id]);

  const loadExtensions = useCallback(async () => {
    try {
      const res = await api.extensions(profile.id);
      setExtensions(res.extensions ?? []);
    } catch {
      /* ignore */
    }
  }, [profile.id]);

  const loadLogs = useCallback(async () => {
    try {
      const res = await api.logs(profile.id);
      setLogs(res.logs ?? "");
    } catch {
      /* ignore */
    }
  }, [profile.id]);

  useEffect(() => {
    if (tab === "snapshots") void loadSnapshots();
    if (tab === "extensions") void loadExtensions();
    if (tab === "logs") void loadLogs();
  }, [tab, loadSnapshots, loadExtensions, loadLogs]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      await onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : t.actionFailed, "error");
    } finally {
      setBusy(false);
    }
  };

  const openLive = (mode: "watch" | "control") =>
    run(async () => {
      const data = await api.takeoverUrl(profile.id, mode);
      setLive({ mode, url: data.url });
      if (mode === "control") {
        toast(t.controlAcquired, "info");
      }
    });

  const leaseMs = profile.leaseExpiresAt ? Math.max(0, profile.leaseExpiresAt - now) : null;
  const leaseClock =
    leaseMs !== null && leaseMs > 0
      ? `${String(Math.floor(leaseMs / 60000)).padStart(2, "0")}:${String(Math.floor((leaseMs % 60000) / 1000)).padStart(2, "0")}`
      : null;

  const origin = window.location.origin;
  const mcpEndpoint = `${origin}/mcp`;
  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        veltab: {
          url: mcpEndpoint,
          headers: { Authorization: "Bearer <API_KEY>" },
        },
      },
    },
    null,
    2,
  );
  const cdpSnippet = `const browser = await chromium.connectOverCDP("${origin}/cdp/${profile.id}", {\n  headers: { Authorization: "Bearer <API_KEY>" }\n});`;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="vt-btn vt-btn-outline h-9 w-9 p-0" onClick={onBack} aria-label={t.back}>
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="truncate font-mono text-base font-semibold">{profile.name}</h1>
            <span
              className={`vt-pill ${
                !profile.running
                  ? ""
                  : profile.controller === "human"
                    ? "vt-pill-warn"
                    : "vt-pill-running"
              }`}
            >
              <span
                className={`console-dot ${
                  !profile.running
                    ? "console-dot-idle"
                    : profile.controller === "human"
                      ? "console-dot-warn"
                      : ""
                }`}
              />
              {!profile.running
                ? t.stopped
                : profile.controller === "human"
                  ? t.humanHolder(profile.leaseHolder ?? "")
                  : profile.controller === "automation"
                    ? t.aiOperating
                    : t.running}
            </span>
          </div>
          <p className="mt-0.5 font-mono text-xs text-[var(--vt-text-tertiary)]">
            id: {profile.id} · seed: {profile.seed} · {profile.timezone} · {profile.lang}
          </p>
        </div>
        <span className="flex-1" />
        {profile.running ? (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="vt-btn vt-btn-outline" disabled={busy} onClick={() => openLive("watch")}>
              <Eye className="h-4 w-4" /> {t.watch}
            </button>
            {canOperate && (
              <button type="button" className="vt-btn vt-btn-primary" disabled={busy} onClick={() => openLive("control")}>
                <Hand className="h-4 w-4" /> {t.takeover}
              </button>
            )}
            {canOperate && (
              <button
                type="button"
                className="vt-btn vt-btn-danger"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    setLive(null);
                    await api.action(profile.id, "stop");
                  })
                }
              >
                <Square className="h-3.5 w-3.5" /> {t.stop}
              </button>
            )}
          </div>
        ) : (
          canOperate && (
            <button
              type="button"
              className="vt-btn vt-btn-primary"
              disabled={busy}
              onClick={() => run(async () => { await api.action(profile.id, "start"); })}
            >
              <Play className="h-4 w-4" /> {t.start}
            </button>
          )
        )}
      </div>

      {/* Main Grid: Live Workbench + Right Side */}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-5">
          {/* Stitch Browser Chrome Frame */}
          <div className="vt-card overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 border-b border-[var(--vt-border-default)] px-4 py-2.5">
              <div className="flex items-center gap-1.5" aria-hidden="true">
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
              </div>
              <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-[var(--vt-border-default)] bg-[var(--vt-bg-muted)] px-3 py-1 font-mono text-xs text-[var(--vt-text-secondary)]">
                <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--vt-status-ok)]" />
                <span className="truncate">
                  {profile.proxy || t.direct} · {profile.timezone} · {profile.lang}
                </span>
              </div>
              {profile.running && live && (
                <div className="flex items-center gap-2">
                  <span className={`vt-pill ${live.mode === "control" ? "vt-pill-warn" : "vt-pill-running"}`}>
                    {live.mode === "control"
                      ? t.controllingBadge(leaseClock || undefined)
                      : t.watchingReadOnly}
                  </span>
                  {live.mode === "watch" && canOperate ? (
                    <button type="button" className="vt-btn vt-btn-primary h-7 px-2.5 text-xs" disabled={busy} onClick={() => openLive("control")}>
                      <Hand className="h-3.5 w-3.5" /> {t.takeover}
                    </button>
                  ) : live.mode === "control" ? (
                    <button
                      type="button"
                      className="vt-btn vt-btn-outline h-7 px-2.5 text-xs"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await api.lease(profile.id, "release");
                          await openLive("watch");
                        })
                      }
                    >
                      {t.returnToAi}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="vt-btn vt-btn-ghost h-7 px-2 text-xs"
                    onClick={() => window.open(live.url, "_blank")}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    className="vt-btn vt-btn-ghost h-7 px-2 text-xs"
                    onClick={() => setLive(null)}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>

            {profile.running && live ? (
              <iframe
                key={live.url}
                src={live.url}
                title={profile.name}
                className="h-[540px] w-full border-0 bg-black"
                allow="clipboard-read; clipboard-write"
              />
            ) : (
              <div className="flex min-h-[340px] flex-col items-center justify-center gap-3 px-6 py-12 text-center">
                <Monitor className="h-10 w-10 text-[var(--vt-text-tertiary)]" />
                <p className="text-sm font-medium">{t.liveViewTitle}</p>
                <p className="max-w-md text-xs text-[var(--vt-text-secondary)]">{t.liveViewDesc}</p>
                {profile.running ? (
                  <div className="mt-2 flex flex-wrap justify-center gap-2">
                    <button type="button" className="vt-btn vt-btn-outline" disabled={busy} onClick={() => openLive("watch")}>
                      <Eye className="h-4 w-4" /> {t.watchInline}
                    </button>
                    {canOperate && (
                      <button type="button" className="vt-btn vt-btn-primary" disabled={busy} onClick={() => openLive("control")}>
                        <Hand className="h-4 w-4" /> {t.takeoverControl}
                      </button>
                    )}
                  </div>
                ) : (
                  canOperate && (
                    <button
                      type="button"
                      className="vt-btn vt-btn-primary mt-2"
                      disabled={busy}
                      onClick={() => run(async () => { await api.action(profile.id, "start"); })}
                    >
                      <Play className="h-4 w-4" /> {t.startBrowser}
                    </button>
                  )
                )}
              </div>
            )}
          </div>

          {/* Environment Self-check & Proxy Check / Calibrate */}
          <div className="vt-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[var(--vt-brand)]" />
                <h2 className="text-sm font-semibold">{t.envSelfcheckTitle}</h2>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="vt-btn vt-btn-outline h-8 px-3 text-xs"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      setProxyRes(await api.proxyCheck(profile.id));
                    })
                  }
                >
                  {t.checkProxy}
                </button>
                {canOperate && (
                  <button
                    type="button"
                    className="vt-btn vt-btn-outline h-8 px-3 text-xs"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const res = await api.calibrate(profile.id);
                        toast(
                          res.changed ? t.calibratedChanged : t.calibratedUnchanged,
                          "success",
                        );
                      })
                    }
                  >
                    {t.calibrateTzLang}
                  </button>
                )}
                <button
                  type="button"
                  className="vt-btn vt-btn-primary h-8 px-3 text-xs"
                  disabled={!profile.running || busy}
                  onClick={() =>
                    run(async () => {
                      const res = await api.selfcheck(profile.id);
                      setSelfcheck(res.checks ?? []);
                    })
                  }
                >
                  {t.fingerprintSelfcheck}
                </button>
              </div>
            </div>

            {proxyRes && (
              <div className="rounded-lg border border-[var(--vt-border-default)] bg-[var(--vt-bg-muted)] p-3 font-mono text-xs">
                {proxyRes.ok && proxyRes.geo ? (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="vt-pill vt-pill-running">OK</span>
                    <span>IP: {proxyRes.geo.ip}</span>
                    {proxyRes.geo.country && (
                      <span>
                        {proxyRes.geo.country}
                        {proxyRes.geo.city ? ` · ${proxyRes.geo.city}` : ""}
                      </span>
                    )}
                    {proxyRes.geo.timezone && <span>TZ: {proxyRes.geo.timezone}</span>}
                    {proxyRes.latencyMs !== undefined && <span>{proxyRes.latencyMs}ms</span>}
                  </div>
                ) : (
                  <span className="text-[var(--vt-status-danger)]">{proxyRes.error ?? t.proxyCheckFailed}</span>
                )}
              </div>
            )}

            {selfcheck && selfcheck.length > 0 && (
              <div className="grid gap-2 sm:grid-cols-2">
                {selfcheck.map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--vt-border-default)] px-3 py-2 text-xs"
                  >
                    <span className="font-mono font-medium">{item.name}</span>
                    <span className="min-w-0 flex-1 truncate text-right font-mono text-[var(--vt-text-secondary)]">
                      {item.detail}
                    </span>
                    <span
                      className={`vt-pill ${
                        item.status === "pass"
                          ? "vt-pill-running"
                          : item.status === "fail"
                            ? "vt-pill-danger"
                            : "vt-pill-warn"
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Tabbed Inspector */}
        <div className="vt-card overflow-hidden">
          <div className="flex overflow-x-auto border-b border-[var(--vt-border-default)]">
            {(
              [
                ["settings", t.browserSettings],
                ["snapshots", t.snapshots],
                ["extensions", t.extensions],
                ["connect", t.connection],
                ["logs", t.logs],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`shrink-0 px-3.5 py-2.5 text-xs font-medium transition-colors ${
                  tab === k
                    ? "border-b-2 border-[var(--vt-brand)] text-[var(--vt-text-primary)]"
                    : "text-[var(--vt-text-secondary)] hover:text-[var(--vt-text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="p-4 space-y-4">
            {tab === "settings" && (
              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.name}</label>
                  <input
                    className="vt-input font-mono text-xs"
                    value={name}
                    disabled={!canOperate}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.proxy}</label>
                  <input
                    className="vt-input font-mono text-xs"
                    placeholder="socks5://user:pass@host:1080"
                    value={proxy}
                    disabled={!canOperate}
                    onChange={(e) => {
                      setProxy(e.target.value);
                      setProxyTouched(true);
                    }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.timezone}</label>
                    <TimezoneSelect value={timezone} onChange={setTimezone} locale={locale} disabled={!canOperate} />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.language}</label>
                    <LanguageSelect value={lang} onChange={setLang} locale={locale} disabled={!canOperate} />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.tags}</label>
                  <input className="vt-input text-xs" value={tags} disabled={!canOperate} onChange={(e) => setTags(e.target.value)} />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.startUrl}</label>
                  <input className="vt-input font-mono text-xs" placeholder="https://..." value={startUrl} disabled={!canOperate} onChange={(e) => setStartUrl(e.target.value)} />
                </div>
                {canOperate && (
                  <button
                    type="button"
                    className="vt-btn vt-btn-primary w-full"
                    disabled={busy || !name.trim()}
                    onClick={() =>
                      run(async () => {
                        const body: Record<string, unknown> = {
                          name: name.trim(),
                          timezone: timezone.trim(),
                          lang: lang.trim(),
                          startUrl: startUrl.trim(),
                          tags: tags.split(",").map((s) => s.trim()).filter(Boolean),
                        };
                        if (proxyTouched) body.proxy = proxy.trim();
                        await api.updateProfile(profile.id, body);
                        setProxyTouched(false);
                        toast(t.saved, "success");
                      })
                    }
                  >
                    {t.save}
                  </button>
                )}

                <div className="border-t border-[var(--vt-border-default)] pt-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs text-[var(--vt-text-secondary)]">
                      <HardDrive className="h-3.5 w-3.5" /> {t.diskUsage}
                    </span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        className="vt-btn vt-btn-outline h-7 px-2.5 text-xs"
                        disabled={busy || !profile.running}
                        onClick={() => run(async () => { setDisk(await api.disk(profile.id)); })}
                      >
                        {t.check}
                      </button>
                      {canOperate && (
                        <button
                          type="button"
                          className="vt-btn vt-btn-outline h-7 px-2.5 text-xs"
                          disabled={busy || !profile.running}
                          onClick={() =>
                            run(async () => {
                              await api.cleanCache(profile.id);
                              setDisk(await api.disk(profile.id));
                              toast(t.cacheCleaned, "success");
                            })
                          }
                        >
                          {t.cleanCache}
                        </button>
                      )}
                    </div>
                  </div>
                  {disk && (
                    <p className="font-mono text-xs text-[var(--vt-text-secondary)]">
                      {t.totalLabel}: {disk.totalMb} MB · {t.cacheLabel}: {disk.cacheMb} MB
                    </p>
                  )}
                </div>
              </div>
            )}

            {tab === "snapshots" && (
              <div className="space-y-3">
                {canOperate && (
                  <div className="flex gap-2">
                    <input
                      className="vt-input text-xs"
                      placeholder={t.snapshotLabel}
                      value={snapLabel}
                      onChange={(e) => setSnapLabel(e.target.value)}
                    />
                    <button
                      type="button"
                      className="vt-btn vt-btn-primary shrink-0"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await api.createSnapshot(profile.id, snapLabel.trim());
                          setSnapLabel("");
                          await loadSnapshots();
                          toast(t.snapshotCreated, "success");
                        })
                      }
                    >
                      <Camera className="h-3.5 w-3.5" /> {t.create}
                    </button>
                  </div>
                )}
                {!snapshots.length ? (
                  <p className="py-6 text-center text-xs text-[var(--vt-text-tertiary)]">
                    {t.noSnapshots}
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--vt-border-default)] rounded-lg border border-[var(--vt-border-default)]">
                    {snapshots.map((s) => (
                      <div key={s.name} className="flex items-center gap-2 px-3 py-2 text-xs">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-mono font-medium">{s.name}</p>
                          <p className="font-mono text-[11px] text-[var(--vt-text-tertiary)]">
                            {(s.size / 1024 / 1024).toFixed(1)} MB · {s.createdAt.slice(0, 16).replace("T", " ")}
                          </p>
                        </div>
                        {canOperate && (
                          <>
                            <button
                              type="button"
                              className="vt-btn vt-btn-outline h-7 px-2 text-xs"
                              disabled={busy}
                              title={t.restore}
                              onClick={() => setConfirm({ kind: "restore-snapshot", name: s.name })}
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              className="vt-btn vt-btn-danger h-7 px-2 text-xs"
                              disabled={busy}
                              onClick={() => setConfirm({ kind: "delete-snapshot", name: s.name })}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === "extensions" && (
              <div className="space-y-3">
                {canOperate && (
                  <div className="space-y-2">
                    <input
                      ref={extFileRef}
                      type="file"
                      accept=".zip"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        void run(async () => {
                          await api.installExtension(profile.id, file);
                          await loadExtensions();
                          toast(t.extInstalled, "success");
                        });
                      }}
                    />
                    <button
                      type="button"
                      className="vt-btn vt-btn-primary w-full"
                      disabled={busy}
                      onClick={() => extFileRef.current?.click()}
                    >
                      <Upload className="h-3.5 w-3.5" /> {t.installExtension}
                    </button>
                    <p className="text-xs text-[var(--vt-text-tertiary)]">
                      {t.extensionRestartHint}
                    </p>
                  </div>
                )}
                {!extensions.length ? (
                  <p className="py-6 text-center text-xs text-[var(--vt-text-tertiary)]">
                    {t.noExtensions}
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--vt-border-default)] rounded-lg border border-[var(--vt-border-default)]">
                    {extensions.map((ext) => (
                      <div key={ext} className="flex items-center justify-between px-3 py-2 text-xs">
                        <span className="flex items-center gap-2 font-mono">
                          <Puzzle className="h-3.5 w-3.5 text-[var(--vt-brand)]" /> {ext}
                        </span>
                        {canOperate && (
                          <button
                            type="button"
                            className="vt-btn vt-btn-danger h-7 px-2 text-xs"
                            disabled={busy}
                            onClick={() => setConfirm({ kind: "delete-extension", name: ext })}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === "connect" && (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">{t.mcpTitle}</span>
                    <CopyBtn value={mcpConfig} locale={locale} />
                  </div>
                  <p className="text-xs text-[var(--vt-text-secondary)]">{t.connectAiSub}</p>
                  <p className="font-mono text-[11px] text-[var(--vt-text-secondary)]">
                    {t.mcpEndpoint}: {mcpEndpoint}
                    <br />
                    Authorization: Bearer &lt;API_KEY&gt;
                  </p>
                  <pre className="overflow-x-auto rounded-lg border border-[var(--vt-border-default)] bg-[var(--vt-bg-muted)] p-2.5 font-mono text-[11px] text-[var(--vt-text-secondary)]">
                    {mcpConfig}
                  </pre>
                  <p className="text-xs text-[var(--vt-text-tertiary)]">{t.mcpHint}</p>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">Playwright CDP</span>
                    <CopyBtn value={cdpSnippet} locale={locale} />
                  </div>
                  <pre className="overflow-x-auto rounded-lg border border-[var(--vt-border-default)] bg-[var(--vt-bg-muted)] p-2.5 font-mono text-[11px] text-[var(--vt-text-secondary)]">
                    {cdpSnippet}
                  </pre>
                </div>
              </div>
            )}

            {tab === "logs" && (
              <div className="space-y-2">
                <div className="flex justify-end">
                  <button type="button" className="vt-btn vt-btn-outline h-7 px-2.5 text-xs" onClick={loadLogs}>
                    <RefreshCw className="h-3 w-3" /> {t.refresh}
                  </button>
                </div>
                <pre className="max-h-96 overflow-auto rounded-lg border border-[var(--vt-border-default)] bg-[var(--vt-bg-muted)] p-3 font-mono text-[11px] leading-relaxed text-[var(--vt-text-secondary)]">
                  {logs || t.noLogs}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="vt-elevated w-full max-w-md space-y-4 p-6">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">
                {confirm.kind === "restore-snapshot" ? t.restore : t.delete}
              </h2>
              <button type="button" className="vt-btn vt-btn-ghost h-8 w-8 p-0" onClick={() => setConfirm(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="break-all text-sm text-[var(--vt-text-secondary)]">
              {confirm.kind === "restore-snapshot"
                ? t.confirmRestore(confirm.name)
                : confirm.kind === "delete-snapshot"
                  ? t.confirmDeleteSnapshot(confirm.name)
                  : t.confirmDeleteExtension(confirm.name)}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="vt-btn vt-btn-outline" onClick={() => setConfirm(null)}>
                {t.cancel}
              </button>
              <button
                type="button"
                className={`vt-btn ${confirm.kind === "restore-snapshot" ? "vt-btn-primary" : "vt-btn-danger"}`}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    if (confirm.kind === "restore-snapshot") {
                      await api.restoreSnapshot(profile.id, confirm.name);
                      toast(t.snapshotRestored, "success");
                    } else if (confirm.kind === "delete-snapshot") {
                      await api.deleteSnapshot(profile.id, confirm.name);
                      await loadSnapshots();
                    } else {
                      await api.removeExtension(profile.id, confirm.name);
                      await loadExtensions();
                    }
                    setConfirm(null);
                  })
                }
              >
                {confirm.kind === "restore-snapshot" ? t.restore : t.delete}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

