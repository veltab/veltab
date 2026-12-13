import {
  Download,
  Eye,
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
import { LanguageSelect, LocaleSwitcher, TimezoneSelect } from "@/components/locale-select";
import { api, ApiError, type Profile, type User } from "@/lib/api";
import { isLocale, messages, resolveLocale, type Locale } from "@/lib/i18n";

type ToastState = { message: string; severity: "success" | "error" | "info" } | null;

function LoginScreen({
  locale,
  onLocaleChange,
  onLoggedIn,
}: {
  locale: Locale;
  onLocaleChange: (next: Locale) => void;
  onLoggedIn: () => Promise<void>;
}) {
  const t = messages(locale);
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
      setError(err instanceof Error ? err.message : t.signInFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center px-4">
      <div className="absolute top-4 right-4">
        <LocaleSwitcher locale={locale} onChange={onLocaleChange} />
      </div>
      <form onSubmit={submit} className="vt-card w-full max-w-sm space-y-5 p-7">
        <div className="flex items-center gap-2.5">
          <BrandMark size={28} />
          <div>
            <p className="text-base font-semibold tracking-tight">Veltab</p>
            <p className="text-xs text-[var(--vt-text-3)]">{t.tagline}</p>
          </div>
        </div>
        {error && (
          <p className="rounded-lg border border-[var(--vt-danger)]/40 bg-[var(--vt-danger)]/10 px-3 py-2 text-xs text-[var(--vt-danger)]">
            {error}
          </p>
        )}
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{t.username}</label>
            <input className="vt-input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{t.password}</label>
            <input className="vt-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </div>
        </div>
        <button type="submit" className="vt-btn vt-btn-primary h-10 w-full" disabled={busy || !password}>
          {t.signIn}
        </button>
      </form>
    </div>
  );
}

function CreateModal({
  locale,
  onClose,
  onCreated,
  toast,
}: {
  locale: Locale;
  onClose: () => void;
  onCreated: () => Promise<void>;
  toast: ToastFn;
}) {
  const t = messages(locale);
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
      toast(t.browserCreated, "success");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : t.createFailed, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <form onSubmit={submit} className="vt-elevated w-full max-w-md space-y-4 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">{t.newBrowserProfile}</h2>
          <button type="button" className="vt-btn vt-btn-ghost h-8 w-8 p-0" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{t.name}</label>
            <input className="vt-input" required placeholder="us-shop-01" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{t.proxyCreateLabel}</label>
            <input className="vt-input font-mono text-xs" placeholder="socks5://user:pass@host:1080" value={proxy} onChange={(e) => setProxy(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{t.timezone}</label>
              <TimezoneSelect value={timezone} onChange={setTimezone} locale={locale} />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{t.language}</label>
              <LanguageSelect value={lang} onChange={setLang} locale={locale} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{t.tags}</label>
            <input className="vt-input text-xs" placeholder="amazon, us" value={tags} onChange={(e) => setTags(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-2)]">{t.startUrlOptional}</label>
            <input className="vt-input font-mono text-xs" placeholder="https://..." value={startUrl} onChange={(e) => setStartUrl(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-xs text-[var(--vt-text-2)]">
            <input type="checkbox" checked={startNow} onChange={(e) => setStartNow(e.target.checked)} />
            {t.startImmediately}
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="vt-btn vt-btn-outline" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="vt-btn vt-btn-primary" disabled={busy || !name.trim()}>
            <Plus className="h-4 w-4" /> {t.create}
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
  const [locale, setLocale] = useState<Locale>(() => {
    const saved = localStorage.getItem("veltab-locale") ?? localStorage.getItem("veltab-lang");
    if (isLocale(saved)) return saved;
    if (saved === "zh") return "zh-CN";
    if (saved === "en") return "en";
    return resolveLocale(navigator.language);
  });
  const t = messages(locale);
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
    document.documentElement.lang = locale;
    localStorage.setItem("veltab-locale", locale);
  }, [locale]);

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
    return <LoginScreen locale={locale} onLocaleChange={setLocale} onLoggedIn={loadMe} />;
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
    const pwd = window.prompt(t.backupPrompt);
    if (pwd === null) return;
    try {
      const blob = pwd ? await api.backupEncrypted(pwd) : await api.backupPlain();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `veltab-backup-${new Date().toISOString().slice(0, 10)}.tar.gz${pwd ? ".enc" : ""}`;
      a.click();
      toast(t.backupDownloaded, "success");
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
              <Monitor className="h-3.5 w-3.5" /> {t.browsers}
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
                  <Users className="h-3.5 w-3.5" /> {t.users}
                </button>
                <button
                  type="button"
                  className={`vt-btn h-8 px-3 text-xs ${page === "audit" ? "vt-btn-outline" : "vt-btn-ghost"}`}
                  onClick={() => {
                    setSelectedId(null);
                    setPage("audit");
                  }}
                >
                  <Shield className="h-3.5 w-3.5" /> {t.audit}
                </button>
              </>
            )}
          </nav>

          <span className="flex-1" />

          <div className="flex items-center gap-1.5">
            {isAdmin && (
              <>
                <button type="button" className="vt-btn vt-btn-ghost h-8 px-2.5 text-xs" onClick={downloadBackup}>
                  <Download className="h-3.5 w-3.5" /> {t.backup}
                </button>
                <input
                  ref={restoreRef}
                  type="file"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const pwd = window.prompt(t.restorePrompt) ?? "";
                    try {
                      await api.restore(f, pwd);
                      await refresh();
                      toast(t.backupRestored, "success");
                    } catch (err) {
                      toast(err instanceof Error ? err.message : "Restore failed", "error");
                    }
                    e.target.value = "";
                  }}
                />
                <button type="button" className="vt-btn vt-btn-ghost h-8 px-2.5 text-xs" onClick={() => restoreRef.current?.click()}>
                  <Upload className="h-3.5 w-3.5" /> {t.restore}
                </button>
              </>
            )}
            <LocaleSwitcher locale={locale} onChange={setLocale} />
            <button
              type="button"
              className="vt-btn vt-btn-ghost h-8 w-8 p-0"
              onClick={() => {
                setExplicitTheme(true);
                setTheme((prev) => (prev === "dark" ? "light" : "dark"));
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
              title={t.signOut}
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
            locale={locale}
            toast={toast}
            onBack={() => setSelectedId(null)}
            onChanged={refresh}
          />
        ) : page === "users" && isAdmin ? (
          <UsersView locale={locale} toast={toast} />
        ) : page === "audit" && isAdmin ? (
          <AuditView locale={locale} toast={toast} />
        ) : (
          <div className="space-y-5">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative min-w-56 flex-1 max-w-md">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--vt-text-3)]" />
                <input
                  className="vt-input pl-9 text-xs"
                  placeholder={t.searchPlaceholder}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["all", t.all],
                    ["running", t.running],
                    ["automation", t.ai],
                    ["human", t.human],
                    ["stopped", t.stopped],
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
                    <Square className="h-3.5 w-3.5" /> {t.stopAll}
                  </button>
                  <button type="button" className="vt-btn vt-btn-primary h-9 px-4" onClick={() => setCreating(true)}>
                    <Plus className="h-4 w-4" /> {t.newShort}
                  </button>
                </div>
              )}
            </div>

            {/* Grid */}
            {!visible.length ? (
              <div className="vt-card flex flex-col items-center justify-center gap-3 py-16 text-center">
                <Monitor className="h-10 w-10 text-[var(--vt-text-3)]" />
                <p className="text-sm font-medium">{t.noProfilesTitle}</p>
                <p className="max-w-sm text-xs text-[var(--vt-text-2)]">
                  {t.noProfilesDesc}
                </p>
                {canOperate && (
                  <button type="button" className="vt-btn vt-btn-primary mt-1" onClick={() => setCreating(true)}>
                    <Plus className="h-4 w-4" /> {t.newBrowser}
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
                          ? t.stopped
                          : p.controller === "human"
                            ? t.humanControl
                            : p.controller === "automation"
                              ? t.aiOperating
                              : t.running}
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
                        {p.proxy || t.direct} · {p.timezone} · {p.lang}
                      </p>
                      <span className="flex-1" />
                      <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--vt-border)] pt-3">
                        {p.running ? (
                          <>
                            <button type="button" className="vt-btn vt-btn-outline h-8 px-2.5 text-xs" onClick={() => setSelectedId(p.id)}>
                              <Eye className="h-3.5 w-3.5" /> {t.openWorkbench}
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
                                <Hand className="h-3.5 w-3.5" /> {t.takeover}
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
                                <Play className="h-3.5 w-3.5" /> {t.start}
                              </button>
                            )}
                            <button type="button" className="vt-btn vt-btn-outline h-8 px-2.5 text-xs" onClick={() => setSelectedId(p.id)}>
                              {t.details}
                            </button>
                            <span className="flex-1" />
                            {canOperate && (
                              <button
                                type="button"
                                className="vt-btn vt-btn-danger h-8 px-2 text-xs"
                                onClick={async () => {
                                  if (!window.confirm(t.confirmDeleteProfile(p.name))) return;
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
          locale={locale}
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
