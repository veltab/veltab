import {
  Download,
  Eye,
  Globe,
  Hand,
  LogOut,
  Monitor,
  Moon,
  Play,
  Plus,
  Search,
  Shield,
  Square,
  Sun,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AuditView, UsersView } from "@/components/admin-views";
import { BrandMark } from "@/components/brand";
import { BrowserDetail, type ToastFn } from "@/components/browser-detail";
import { api, ApiError, type Profile, type User } from "@/lib/api";

type ToastState = { message: string; severity: "success" | "error" | "info" } | null;

function LoginScreen({
  zh,
  onLoggedIn,
}: {
  zh: boolean;
  onLoggedIn: () => Promise<void>;
}) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.login(username.trim() || "admin", password);
      await onLoggedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? "登录失败" : "Sign in failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <form onSubmit={submit} className="vt-card w-full max-w-sm space-y-5 p-7">
        <div className="flex items-center gap-2.5">
          <BrandMark size={28} />
          <div>
            <p className="text-base font-semibold tracking-tight">Veltab</p>
            <p className="text-xs text-[var(--vt-text-3)]">
              {zh ? "一页一世界，彼此零关联" : "Every tab, a world apart"}
            </p>
          </div>
        </div>
        {error && (
          <p className="rounded-lg border border-[var(--vt-danger)]/40 bg-[var(--vt-danger)]/10 px-3 py-2 text-xs text-[var(--vt-danger)]">
            {error}
          </p>
        )}
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "用户名" : "Username"}</label>
            <input className="vt-input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "密码" : "Password"}</label>
            <input className="vt-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </div>
        </div>
        <button type="submit" className="vt-btn vt-btn-primary h-10 w-full" disabled={busy || !password}>
          {zh ? "登录" : "Sign in"}
        </button>
      </form>
    </div>
  );
}

function CreateModal({
  zh,
  onClose,
  onCreated,
  toast,
}: {
  zh: boolean;
  onClose: () => void;
  onCreated: () => Promise<void>;
  toast: ToastFn;
}) {
  const [name, setName] = useState("");
  const [proxy, setProxy] = useState("");
  const [timezone, setTimezone] = useState("auto");
  const [lang, setLang] = useState("auto");
  const [tags, setTags] = useState("");
  const [startUrl, setStartUrl] = useState("");
  const [startNow, setStartNow] = useState(true);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createProfile({
        name: name.trim(),
        proxy: proxy.trim(),
        timezone: timezone.trim() || "auto",
        lang: lang.trim() || "auto",
        tags: tags.split(",").map((s) => s.trim()).filter(Boolean),
        startUrl: startUrl.trim(),
        start: startNow,
      });
      await onCreated();
      toast(zh ? "浏览器已创建" : "Browser created", "success");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : (zh ? "创建失败" : "Create failed"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <form onSubmit={submit} className="vt-elevated w-full max-w-md space-y-4 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">{zh ? "新建指纹浏览器" : "New browser profile"}</h2>
          <button type="button" className="vt-btn vt-btn-ghost h-8 w-8 p-0" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "名称" : "Name"}</label>
            <input className="vt-input" required placeholder="us-shop-01" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "代理（可选，时区/语言默认自动跟随出口 IP）" : "Proxy (optional; TZ & lang auto-follow exit IP)"}</label>
            <input className="vt-input font-mono text-xs" placeholder="socks5://user:pass@host:1080" value={proxy} onChange={(e) => setProxy(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "时区" : "Timezone"}</label>
              <input className="vt-input font-mono text-xs" value={timezone} onChange={(e) => setTimezone(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "语言" : "Language"}</label>
              <input className="vt-input font-mono text-xs" value={lang} onChange={(e) => setLang(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "标签（逗号分隔）" : "Tags"}</label>
            <input className="vt-input text-xs" placeholder="amazon, us" value={tags} onChange={(e) => setTags(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{zh ? "启动页 URL（可选）" : "Start URL (optional)"}</label>
            <input className="vt-input font-mono text-xs" placeholder="https://..." value={startUrl} onChange={(e) => setStartUrl(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-xs text-[var(--vt-text-2)]">
            <input type="checkbox" checked={startNow} onChange={(e) => setStartNow(e.target.checked)} />
            {zh ? "创建后立即启动" : "Start immediately after creation"}
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="vt-btn vt-btn-outline" onClick={onClose}>
            {zh ? "取消" : "Cancel"}
          </button>
          <button type="submit" className="vt-btn vt-btn-primary" disabled={busy || !name.trim()}>
            <Plus className="h-4 w-4" /> {zh ? "创建" : "Create"}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function App() {
  const [explicitTheme, setExplicitTheme] = useState<boolean>(() => {
    const saved = localStorage.getItem("veltab-theme");
    return saved === "light" || saved === "dark";
  });
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    const saved = localStorage.getItem("veltab-theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  });
  const [zh, setZh] = useState<boolean>(() => {
    const saved = localStorage.getItem("veltab-lang");
    if (saved) return saved === "zh";
    return navigator.language.toLowerCase().startsWith("zh");
  });
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [page, setPage] = useState<"browsers" | "users" | "audit">("browsers");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "running" | "automation" | "human" | "stopped">("all");
  const [creating, setCreating] = useState(false);
  const [toastState, setToastState] = useState<ToastState>(null);
  const [thumbTick, setThumbTick] = useState(0);
  const restoreRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (explicitTheme || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = (e: MediaQueryListEvent) => setTheme(e.matches ? "light" : "dark");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [explicitTheme]);

  useEffect(() => {
    document.documentElement.classList.remove("dark", "light");
    document.documentElement.classList.add(theme);
    if (explicitTheme) {
      localStorage.setItem("veltab-theme", theme);
    }
  }, [theme, explicitTheme]);

  useEffect(() => {
    localStorage.setItem("veltab-lang", zh ? "zh" : "en");
  }, [zh]);

  const toast: ToastFn = useCallback((message, severity = "success") => {
    setToastState({ message, severity });
  }, []);

  useEffect(() => {
    if (!toastState) return;
    const t = setTimeout(() => setToastState(null), 4000);
    return () => clearTimeout(t);
  }, [toastState]);

  const loadMe = useCallback(async () => {
    try {
      const res = await api.me();
      setUser(res.user);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  const refresh = useCallback(async () => {
    if (!user) return;
    try {
      const res = await api.profiles();
      setProfiles(res.profiles ?? []);
      setThumbTick((n) => n + 1);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        return;
      }
      toast(err instanceof Error ? err.message : "Failed to load profiles", "error");
    }
  }, [user, toast]);

  useEffect(() => {
    if (!user) return;
    void refresh();
    const t = setInterval(refresh, 8000);
    return () => clearInterval(t);
  }, [user, refresh]);

  if (user === undefined) {
    return <div className="flex min-h-screen items-center justify-center text-xs text-[var(--vt-text-3)]">Loading…</div>;
  }
  if (user === null) {
    return <LoginScreen zh={zh} onLoggedIn={loadMe} />;
  }

  const isAdmin = user.role === "admin";
  const canOperate = user.role !== "viewer";
  const selectedProfile = selectedId ? profiles.find((p) => p.id === selectedId) ?? null : null;

  const visible = profiles.filter((p) => {
    const q = search.trim().toLowerCase();
    const matchQ =
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.timezone.toLowerCase().includes(q) ||
      (p.tags ?? []).some((t) => t.toLowerCase().includes(q));
    const matchS =
      statusFilter === "all" ||
      (statusFilter === "running" && p.running) ||
      (statusFilter === "automation" && p.running && p.controller === "automation") ||
      (statusFilter === "human" && p.running && p.controller === "human") ||
      (statusFilter === "stopped" && !p.running);
    return matchQ && matchS;
  });

  const downloadBackup = async () => {
    const pwd = window.prompt(zh ? "输入加密密码（留空则明文导出）" : "Encryption password (leave blank for plain backup)");
    if (pwd === null) return;
    try {
      const blob = pwd ? await api.backupEncrypted(pwd) : await api.backupPlain();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `veltab-backup-${new Date().toISOString().slice(0, 10)}.tar.gz${pwd ? ".enc" : ""}`;
      a.click();
      toast(zh ? "备份已下载" : "Backup downloaded", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Backup failed", "error");
    }
  };

  return (
    <div className="min-h-screen">
      {/* Unified Stitch v2 Topbar */}
      <header className="sticky top-0 z-30 border-b border-[var(--vt-border)] bg-[var(--vt-surface)]/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-4 px-4 sm:px-6">
          <button
            type="button"
            className="flex items-center gap-2 font-semibold tracking-tight"
            onClick={() => {
              setSelectedId(null);
              setPage("browsers");
            }}
          >
            <BrandMark size={24} />
            <span>Veltab</span>
            <span className="vt-pill text-[11px]">Self-hosted</span>
          </button>

          <nav className="ml-4 flex items-center gap-1">
            <button
              type="button"
              className={`vt-btn h-8 px-3 text-xs ${page === "browsers" ? "vt-btn-outline" : "vt-btn-ghost"}`}
              onClick={() => {
                setSelectedId(null);
                setPage("browsers");
              }}
            >
              <Monitor className="h-3.5 w-3.5" /> {zh ? "浏览器" : "Browsers"}
            </button>
            {isAdmin && (
              <>
                <button
                  type="button"
                  className={`vt-btn h-8 px-3 text-xs ${page === "users" ? "vt-btn-outline" : "vt-btn-ghost"}`}
                  onClick={() => {
                    setSelectedId(null);
                    setPage("users");
                  }}
                >
                  <Users className="h-3.5 w-3.5" /> {zh ? "用户" : "Users"}
                </button>
                <button
                  type="button"
                  className={`vt-btn h-8 px-3 text-xs ${page === "audit" ? "vt-btn-outline" : "vt-btn-ghost"}`}
                  onClick={() => {
                    setSelectedId(null);
                    setPage("audit");
                  }}
                >
                  <Shield className="h-3.5 w-3.5" /> {zh ? "审计" : "Audit"}
                </button>
              </>
            )}
          </nav>

          <span className="flex-1" />

          <div className="flex items-center gap-1.5">
            {isAdmin && (
              <>
                <button type="button" className="vt-btn vt-btn-ghost h-8 px-2.5 text-xs" onClick={downloadBackup}>
                  <Download className="h-3.5 w-3.5" /> {zh ? "备份" : "Backup"}
                </button>
                <input
                  ref={restoreRef}
                  type="file"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const pwd = window.prompt(zh ? "如备份已加密请输入密码（未加密留空）" : "Backup password (leave blank if unencrypted)") ?? "";
                    try {
                      await api.restore(f, pwd);
                      await refresh();
                      toast(zh ? "备份已恢复" : "Backup restored", "success");
                    } catch (err) {
                      toast(err instanceof Error ? err.message : "Restore failed", "error");
                    }
                    e.target.value = "";
                  }}
                />
                <button type="button" className="vt-btn vt-btn-ghost h-8 px-2.5 text-xs" onClick={() => restoreRef.current?.click()}>
                  <Upload className="h-3.5 w-3.5" /> {zh ? "恢复" : "Restore"}
                </button>
              </>
            )}
            <button
              type="button"
              className="vt-btn vt-btn-ghost h-8 px-2 text-xs"
              onClick={() => setZh((v) => !v)}
              title="Language"
            >
              <Globe className="h-3.5 w-3.5" /> {zh ? "EN" : "中文"}
            </button>
            <button
              type="button"
              className="vt-btn vt-btn-ghost h-8 w-8 p-0"
              onClick={() => {
                setExplicitTheme(true);
                setTheme((t) => (t === "dark" ? "light" : "dark"));
              }}
              title="Theme"
            >
              {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
            <span className="hidden font-mono text-xs text-[var(--vt-text-3)] sm:inline">{user.username}</span>
            <button
              type="button"
              className="vt-btn vt-btn-ghost h-8 w-8 p-0"
              onClick={async () => {
                await api.logout();
                setUser(null);
              }}
              title={zh ? "退出" : "Sign out"}
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {selectedProfile ? (
          <BrowserDetail
            profile={selectedProfile}
            canOperate={canOperate}
            zh={zh}
            toast={toast}
            onBack={() => setSelectedId(null)}
            onChanged={refresh}
          />
        ) : page === "users" && isAdmin ? (
          <UsersView zh={zh} toast={toast} />
        ) : page === "audit" && isAdmin ? (
          <AuditView zh={zh} toast={toast} />
        ) : (
          <div className="space-y-5">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative min-w-56 flex-1 max-w-md">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--vt-text-3)]" />
                <input
                  className="vt-input pl-9 text-xs"
                  placeholder={zh ? "搜索名称、标签、时区…" : "Search name, tags, timezone…"}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["all", zh ? "全部" : "All"],
                    ["running", zh ? "运行中" : "Running"],
                    ["automation", zh ? "AI" : "AI"],
                    ["human", zh ? "人工" : "Human"],
                    ["stopped", zh ? "已停止" : "Stopped"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    className={`vt-btn h-8 px-3 text-xs ${statusFilter === k ? "vt-btn-primary" : "vt-btn-outline"}`}
                    onClick={() => setStatusFilter(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="flex-1" />
              {canOperate && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="vt-btn vt-btn-outline h-9 px-3 text-xs"
                    onClick={async () => {
                      try {
                        await api.batch("stop");
                        await refresh();
                      } catch (err) {
                        toast(err instanceof Error ? err.message : "Failed", "error");
                      }
                    }}
                  >
                    <Square className="h-3.5 w-3.5" /> {zh ? "全部停止" : "Stop all"}
                  </button>
                  <button type="button" className="vt-btn vt-btn-primary h-9 px-4" onClick={() => setCreating(true)}>
                    <Plus className="h-4 w-4" /> {zh ? "新建" : "New"}
                  </button>
                </div>
              )}
            </div>

            {/* Grid */}
            {!visible.length ? (
              <div className="vt-card flex flex-col items-center justify-center gap-3 py-16 text-center">
                <Monitor className="h-10 w-10 text-[var(--vt-text-3)]" />
                <p className="text-sm font-medium">{zh ? "还没有浏览器环境" : "No browser profiles yet"}</p>
                <p className="max-w-sm text-xs text-[var(--vt-text-2)]">
                  {zh ? "创建一个持久化指纹浏览器，支持代理自动校准、MCP 自动化与随时人工接管。" : "Create a persistent fingerprint browser with proxy calibration, MCP automation, and instant human takeover."}
                </p>
                {canOperate && (
                  <button type="button" className="vt-btn vt-btn-primary mt-1" onClick={() => setCreating(true)}>
                    <Plus className="h-4 w-4" /> {zh ? "新建浏览器" : "New browser"}
                  </button>
                )}
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {visible.map((p) => (
                  <div key={p.id} className="vt-card flex flex-col overflow-hidden transition-colors hover:border-[var(--vt-brand)]/50">
                    <div
                      className="relative aspect-video cursor-pointer bg-[var(--vt-muted)]"
                      onClick={() => setSelectedId(p.id)}
                    >
                      {p.running && p.cdpReady ? (
                        <img
                          src={`/api/profiles/${p.id}/screenshot?t=${thumbTick}`}
                          alt={p.name}
                          className="h-full w-full object-cover object-top"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center">
                          <Monitor className="h-8 w-8 text-[var(--vt-text-3)]/50" />
                        </div>
                      )}
                      <span
                        className={`vt-pill absolute top-2.5 left-2.5 ${
                          !p.running
                            ? ""
                            : p.controller === "human"
                              ? "vt-pill-warn"
                              : "vt-pill-running"
                        }`}
                      >
                        <span
                          className={`console-dot ${
                            !p.running
                              ? "console-dot-idle"
                              : p.controller === "human"
                                ? "console-dot-warn"
                                : ""
                          }`}
                        />
                        {!p.running
                          ? zh ? "已停止" : "Stopped"
                          : p.controller === "human"
                            ? zh ? "人工控制" : "Human"
                            : p.controller === "automation"
                              ? zh ? "AI 操作中" : "AI"
                              : zh ? "运行中" : "Running"}
                      </span>
                    </div>
                    <div className="flex flex-1 flex-col gap-2 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          className="truncate text-left font-mono text-sm font-semibold hover:text-[var(--vt-brand)]"
                          onClick={() => setSelectedId(p.id)}
                        >
                          {p.name}
                        </button>
                        <span className="shrink-0 font-mono text-[11px] text-[var(--vt-text-3)]">#{p.seed}</span>
                      </div>
                      <p className="truncate font-mono text-xs text-[var(--vt-text-2)]">
                        {p.proxy || (zh ? "直连" : "Direct")} · {p.timezone} · {p.lang}
                      </p>
                      <span className="flex-1" />
                      <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--vt-border)] pt-3">
                        {p.running ? (
                          <>
                            <button type="button" className="vt-btn vt-btn-outline h-8 px-2.5 text-xs" onClick={() => setSelectedId(p.id)}>
                              <Eye className="h-3.5 w-3.5" /> {zh ? "工作台" : "Open"}
                            </button>
                            {canOperate && (
                              <button
                                type="button"
                                className="vt-btn vt-btn-primary h-8 px-2.5 text-xs"
                                onClick={async () => {
                                  try {
                                    const d = await api.takeoverUrl(p.id, "control");
                                    window.open(d.url, "_blank");
                                    await refresh();
                                  } catch (err) {
                                    toast(err instanceof Error ? err.message : "Failed", "error");
                                  }
                                }}
                              >
                                <Hand className="h-3.5 w-3.5" /> {zh ? "接管" : "Take over"}
                              </button>
                            )}
                            <span className="flex-1" />
                            {canOperate && (
                              <button
                                type="button"
                                className="vt-btn vt-btn-danger h-8 px-2 text-xs"
                                onClick={async () => {
                                  await api.action(p.id, "stop");
                                  await refresh();
                                }}
                              >
                                <Square className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            {canOperate && (
                              <button
                                type="button"
                                className="vt-btn vt-btn-primary h-8 px-3 text-xs"
                                onClick={async () => {
                                  try {
                                    await api.action(p.id, "start");
                                    await refresh();
                                  } catch (err) {
                                    toast(err instanceof Error ? err.message : "Start failed", "error");
                                  }
                                }}
                              >
                                <Play className="h-3.5 w-3.5" /> {zh ? "启动" : "Start"}
                              </button>
                            )}
                            <button type="button" className="vt-btn vt-btn-outline h-8 px-2.5 text-xs" onClick={() => setSelectedId(p.id)}>
                              {zh ? "详情" : "Details"}
                            </button>
                            <span className="flex-1" />
                            {canOperate && (
                              <button
                                type="button"
                                className="vt-btn vt-btn-danger h-8 px-2 text-xs"
                                onClick={async () => {
                                  if (!window.confirm(zh ? `确定删除 ${p.name} 及其数据？` : `Delete ${p.name} and its data?`)) return;
                                  await api.deleteProfile(p.id, true);
                                  await refresh();
                                }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {creating && (
        <CreateModal
          zh={zh}
          onClose={() => setCreating(false)}
          onCreated={refresh}
          toast={toast}
        />
      )}

      {toastState && (
        <div className="fixed right-4 bottom-4 z-50">
          <div
            className={`vt-elevated flex items-center gap-2 px-4 py-2.5 text-xs font-medium shadow-lg ${
              toastState.severity === "error"
                ? "border-[var(--vt-danger)]/50 text-[var(--vt-danger)]"
                : toastState.severity === "info"
                  ? "border-[var(--vt-brand)]/50 text-[var(--vt-text)]"
                  : "border-[var(--vt-ok)]/50 text-[var(--vt-ok)]"
            }`}
          >
            <span>{toastState.message}</span>
            <button type="button" onClick={() => setToastState(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
