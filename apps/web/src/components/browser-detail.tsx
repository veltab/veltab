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
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Profile } from "@/lib/api";

export interface ToastFn {
  (message: string, severity?: "success" | "error" | "info"): void;
}

function CopyBtn({ value, zh }: { value: string; zh: boolean }) {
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
      {copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}
    </button>
  );
}

export function BrowserDetail({
  profile,
  canOperate,
  zh,
  toast,
  onBack,
  onChanged,
}: {
  profile: Profile;
  canOperate: boolean;
  zh: boolean;
  toast: ToastFn;
  onBack: () => void;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<{ mode: "watch" | "control"; url: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [tab, setTab] = useState<"settings" | "snapshots" | "extensions" | "logs" | "connect">("settings");

  // Edit form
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
  const [extName, setExtName] = useState("");
  const extFileRef = useRef<HTMLInputElement>(null);
  const [logs, setLogs] = useState("");
  const [disk, setDisk] = useState<{ totalMb: number; cacheMb: number } | null>(null);

  useEffect(() => {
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
      toast(err instanceof Error ? err.message : (zh ? "操作失败" : "Action failed"), "error");
    } finally {
      setBusy(false);
    }
  };

  const openLive = (mode: "watch" | "control") =>
    run(async () => {
      const data = await api.takeoverUrl(profile.id, mode);
      setLive({ mode, url: data.url });
      if (mode === "control") {
        toast(zh ? "已接管控制权，AI 操作暂停" : "Control acquired; automation paused", "info");
      }
    });

  const leaseMs = profile.leaseExpiresAt ? Math.max(0, profile.leaseExpiresAt - now) : null;
  const leaseClock =
    leaseMs !== null && leaseMs > 0
      ? `${String(Math.floor(leaseMs / 60000)).padStart(2, "0")}:${String(Math.floor((leaseMs % 60000) / 1000)).padStart(2, "0")}`
      : null;

  const origin = window.location.origin;
  const mcpCmd = `claude mcp add --transport http veltab ${origin}/mcp --header "Authorization: Bearer <API_KEY>"`;
  const cdpSnippet = `const browser = await chromium.connectOverCDP("${origin}/cdp/${profile.id}", {\n  headers: { Authorization: "Bearer <API_KEY>" }\n});`;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="vt-btn vt-btn-outline h-9 w-9 p-0" onClick={onBack} aria-label="Back">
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
                ? zh ? "已停止" : "Stopped"
                : profile.controller === "human"
                  ? zh ? `人工控制 (${profile.leaseHolder ?? ""})` : `Human (${profile.leaseHolder ?? ""})`
                  : profile.controller === "automation"
                    ? zh ? "AI 操作中" : "AI operating"
                    : zh ? "运行中" : "Running"}
            </span>
          </div>
          <p className="mt-0.5 font-mono text-xs text-[var(--vt-text-3)]">
            id: {profile.id} · seed: {profile.seed} · {profile.timezone} · {profile.lang}
          </p>
        </div>
        <span className="flex-1" />
        {profile.running ? (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="vt-btn vt-btn-outline" disabled={busy} onClick={() => openLive("watch")}>
              <Eye className="h-4 w-4" /> {zh ? "观看" : "Watch"}
            </button>
            {canOperate && (
              <button type="button" className="vt-btn vt-btn-primary" disabled={busy} onClick={() => openLive("control")}>
                <Hand className="h-4 w-4" /> {zh ? "接管" : "Take over"}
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
                <Square className="h-3.5 w-3.5" /> {zh ? "停止" : "Stop"}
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
              <Play className="h-4 w-4" /> {zh ? "启动" : "Start"}
            </button>
          )
        )}
      </div>

      {/* Main Grid: Live Workbench + Right Side */}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-5">
          {/* Stitch Browser Chrome Frame */}
          <div className="vt-card overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 border-b border-[var(--vt-border)] px-4 py-2.5">
              <div className="flex items-center gap-1.5" aria-hidden="true">
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
              </div>
              <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-[var(--vt-border)] bg-[var(--vt-muted)] px-3 py-1 font-mono text-xs text-[var(--vt-text-2)]">
                <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--vt-ok)]" />
                <span className="truncate">
                  {profile.proxy || (zh ? "直连" : "Direct")} · {profile.timezone} · {profile.lang}
                </span>
              </div>
              {profile.running && live && (
                <div className="flex items-center gap-2">
                  <span className={`vt-pill ${live.mode === "control" ? "vt-pill-warn" : "vt-pill-running"}`}>
                    {live.mode === "control"
                      ? zh ? `接管中${leaseClock ? ` · ${leaseClock}` : ""}` : `Controlling${leaseClock ? ` · ${leaseClock}` : ""}`
                      : zh ? "观看中 · 只读" : "Watching · view only"}
                  </span>
                  {live.mode === "watch" && canOperate ? (
                    <button type="button" className="vt-btn vt-btn-primary h-7 px-2.5 text-xs" disabled={busy} onClick={() => openLive("control")}>
                      <Hand className="h-3.5 w-3.5" /> {zh ? "接管" : "Take over"}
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
                      {zh ? "归还 AI" : "Return to AI"}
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
                <Monitor className="h-10 w-10 text-[var(--vt-text-3)]" />
                <p className="text-sm font-medium">
                  {zh ? "实时浏览器画面" : "Live Browser View"}
                </p>
                <p className="max-w-md text-xs text-[var(--vt-text-2)]">
                  {zh
                    ? "观看不打扰自动化。接管后自动化暂停，完成后可一键归还。"
                    : "Watch without interrupting automation. Take over pauses AI until you release."}
                </p>
                {profile.running ? (
                  <div className="mt-2 flex flex-wrap justify-center gap-2">
                    <button type="button" className="vt-btn vt-btn-outline" disabled={busy} onClick={() => openLive("watch")}>
                      <Eye className="h-4 w-4" /> {zh ? "内嵌观看" : "Watch inline"}
                    </button>
                    {canOperate && (
                      <button type="button" className="vt-btn vt-btn-primary" disabled={busy} onClick={() => openLive("control")}>
                        <Hand className="h-4 w-4" /> {zh ? "接管控制" : "Take over"}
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
                      <Play className="h-4 w-4" /> {zh ? "启动浏览器" : "Start browser"}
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
                <h2 className="text-sm font-semibold">
                  {zh ? "风控自检与代理校准" : "Risk Self-check & Proxy Calibration"}
                </h2>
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
                  {zh ? "检测代理" : "Check proxy"}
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
                          res.changed
                            ? zh ? "已按出口 IP 校准时区与语言" : "Calibrated timezone & language to exit IP"
                            : zh ? "当前时区与语言已匹配出口 IP" : "Already aligned with exit IP",
                          "success",
                        );
                      })
                    }
                  >
                    {zh ? "自动校准时区/语言" : "Calibrate TZ/Lang"}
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
                  {zh ? "指纹自检" : "Fingerprint self-check"}
                </button>
              </div>
            </div>

            {proxyRes && (
              <div className="rounded-lg border border-[var(--vt-border)] bg-[var(--vt-muted)] p-3 font-mono text-xs">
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
                  <span className="text-[var(--vt-danger)]">{proxyRes.error ?? "Proxy check failed"}</span>
                )}
              </div>
            )}

            {selfcheck && selfcheck.length > 0 && (
              <div className="grid gap-2 sm:grid-cols-2">
                {selfcheck.map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--vt-border)] px-3 py-2 text-xs"
                  >
                    <span className="font-mono font-medium">{item.name}</span>
                    <span className="min-w-0 flex-1 truncate text-right font-mono text-[var(--vt-text-2)]">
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
          <div className="flex overflow-x-auto border-b border-[var(--vt-border)]">
            {(
              [
                ["settings", zh ? "配置" : "Settings"],
                ["snapshots", zh ? "快照" : "Snapshots"],
                ["extensions", zh ? "扩展" : "Extensions"],
                ["connect", zh ? "AI 连接" : "AI / MCP"],
                ["logs", zh ? "日志" : "Logs"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`shrink-0 px-3.5 py-2.5 text-xs font-medium transition-colors ${
                  tab === k
                    ? "border-b-2 border-[var(--vt-brand)] text-[var(--vt-text)]"
                    : "text-[var(--vt-text-2)] hover:text-[var(--vt-text)]"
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
                  <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "代理 URI" : "Proxy URI"}</label>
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
                    <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "时区" : "Timezone"}</label>
                    <input className="vt-input font-mono text-xs" value={timezone} disabled={!canOperate} onChange={(e) => setTimezone(e.target.value)} />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "语言" : "Language"}</label>
                    <input className="vt-input font-mono text-xs" value={lang} disabled={!canOperate} onChange={(e) => setLang(e.target.value)} />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "标签（逗号分隔）" : "Tags (comma-separated)"}</label>
                  <input className="vt-input text-xs" value={tags} disabled={!canOperate} onChange={(e) => setTags(e.target.value)} />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "启动页 URL" : "Start URL"}</label>
                  <input className="vt-input font-mono text-xs" placeholder="https://..." value={startUrl} disabled={!canOperate} onChange={(e) => setStartUrl(e.target.value)} />
                </div>
                {canOperate && (
                  <button
                    type="button"
                    className="vt-btn vt-btn-primary w-full"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const body: Record<string, unknown> = {
                          timezone: timezone.trim(),
                          lang: lang.trim(),
                          startUrl: startUrl.trim(),
                          tags: tags.split(",").map((s) => s.trim()).filter(Boolean),
                        };
                        if (proxyTouched) body.proxy = proxy.trim();
                        await api.updateProfile(profile.id, body);
                        setProxyTouched(false);
                        toast(zh ? "配置已保存" : "Settings saved", "success");
                      })
                    }
                  >
                    {zh ? "保存配置" : "Save settings"}
                  </button>
                )}

                <div className="border-t border-[var(--vt-border)] pt-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs text-[var(--vt-text-2)]">
                      <HardDrive className="h-3.5 w-3.5" /> {zh ? "磁盘与缓存" : "Disk & Cache"}
                    </span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        className="vt-btn vt-btn-outline h-7 px-2.5 text-xs"
                        disabled={busy || !profile.running}
                        onClick={() => run(async () => { setDisk(await api.disk(profile.id)); })}
                      >
                        {zh ? "查看" : "Check"}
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
                              toast(zh ? "缓存已清理" : "Cache cleaned", "success");
                            })
                          }
                        >
                          {zh ? "清缓存" : "Clean"}
                        </button>
                      )}
                    </div>
                  </div>
                  {disk && (
                    <p className="font-mono text-xs text-[var(--vt-text-2)]">
                      Total: {disk.totalMb} MB · Cache: {disk.cacheMb} MB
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
                      placeholder={zh ? "快照备注（可选）" : "Snapshot label (optional)"}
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
                          toast(zh ? "快照已创建" : "Snapshot created", "success");
                        })
                      }
                    >
                      <Camera className="h-3.5 w-3.5" /> {zh ? "创建" : "Create"}
                    </button>
                  </div>
                )}
                {!snapshots.length ? (
                  <p className="py-6 text-center text-xs text-[var(--vt-text-3)]">
                    {zh ? "暂无快照" : "No snapshots yet"}
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--vt-border)] rounded-lg border border-[var(--vt-border)]">
                    {snapshots.map((s) => (
                      <div key={s.name} className="flex items-center gap-2 px-3 py-2 text-xs">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-mono font-medium">{s.name}</p>
                          <p className="font-mono text-[11px] text-[var(--vt-text-3)]">
                            {(s.size / 1024 / 1024).toFixed(1)} MB · {s.createdAt.slice(0, 16).replace("T", " ")}
                          </p>
                        </div>
                        {canOperate && (
                          <>
                            <button
                              type="button"
                              className="vt-btn vt-btn-outline h-7 px-2 text-xs"
                              disabled={busy}
                              title={zh ? "恢复" : "Restore"}
                              onClick={() =>
                                run(async () => {
                                  await api.restoreSnapshot(profile.id, s.name);
                                  toast(zh ? "已回滚快照" : "Snapshot restored", "success");
                                })
                              }
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              className="vt-btn vt-btn-danger h-7 px-2 text-xs"
                              disabled={busy}
                              onClick={() =>
                                run(async () => {
                                  await api.deleteSnapshot(profile.id, s.name);
                                  await loadSnapshots();
                                })
                              }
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
                      className="vt-input font-mono text-xs"
                      placeholder={zh ? "扩展名称（字母/数字/-/_）" : "Extension name (a-z, 0-9, -, _)"}
                      value={extName}
                      onChange={(e) => setExtName(e.target.value)}
                    />
                    <input
                      ref={extFileRef}
                      type="file"
                      accept=".zip"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const name = extName.trim() || file.name.replace(/\.zip$/i, "").replace(/[^a-zA-Z0-9_-]/g, "-");
                        void run(async () => {
                          await api.installExtension(profile.id, name, file);
                          setExtName("");
                          await loadExtensions();
                          toast(zh ? "扩展已安装，重启浏览器生效" : "Extension installed (restart to load)", "success");
                        });
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      className="vt-btn vt-btn-primary w-full"
                      disabled={busy}
                      onClick={() => extFileRef.current?.click()}
                    >
                      <Upload className="h-3.5 w-3.5" /> {zh ? "上传扩展 (.zip)" : "Upload extension (.zip)"}
                    </button>
                  </div>
                )}
                {!extensions.length ? (
                  <p className="py-6 text-center text-xs text-[var(--vt-text-3)]">
                    {zh ? "未安装扩展" : "No extensions installed"}
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--vt-border)] rounded-lg border border-[var(--vt-border)]">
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
                            onClick={() =>
                              run(async () => {
                                await api.removeExtension(profile.id, ext);
                                await loadExtensions();
                              })
                            }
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
                    <span className="text-xs font-medium">Claude Code / MCP</span>
                    <CopyBtn value={mcpCmd} zh={zh} />
                  </div>
                  <pre className="overflow-x-auto rounded-lg border border-[var(--vt-border)] bg-[var(--vt-muted)] p-2.5 font-mono text-[11px] text-[var(--vt-text-2)]">
                    {mcpCmd}
                  </pre>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">Playwright CDP</span>
                    <CopyBtn value={cdpSnippet} zh={zh} />
                  </div>
                  <pre className="overflow-x-auto rounded-lg border border-[var(--vt-border)] bg-[var(--vt-muted)] p-2.5 font-mono text-[11px] text-[var(--vt-text-2)]">
                    {cdpSnippet}
                  </pre>
                </div>
              </div>
            )}

            {tab === "logs" && (
              <div className="space-y-2">
                <div className="flex justify-end">
                  <button type="button" className="vt-btn vt-btn-outline h-7 px-2.5 text-xs" onClick={loadLogs}>
                    <RefreshCw className="h-3 w-3" /> {zh ? "刷新" : "Refresh"}
                  </button>
                </div>
                <pre className="max-h-96 overflow-auto rounded-lg border border-[var(--vt-border)] bg-[var(--vt-muted)] p-3 font-mono text-[11px] leading-relaxed text-[var(--vt-text-2)]">
                  {logs || (zh ? "暂无日志" : "No logs")}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export { Plus, Terminal };
