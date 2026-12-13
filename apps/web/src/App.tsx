import {
  Check,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Globe,
  Hand,
  LayoutGrid,
  List,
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
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AuditView } from "@/components/admin-views";
import { BrandMark } from "@/components/brand";
import { BrowserDetail, type ToastFn } from "@/components/browser-detail";
import { ConfirmDialog } from "@veltab/console/confirm-dialog";
import { LanguageSelect, LocaleSwitcher, TimezoneSelect } from "@veltab/console/locale-select";
import { Toast, useToast } from "@veltab/console/toast";
import { AdvancedSection, TagInput } from "@veltab/console/form-controls";
import { api, ApiError, type Profile, type User } from "@/lib/api";
import { isLocale, LOCALE_OPTIONS, messages, resolveLocale, type Locale } from "@veltab/console/i18n";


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
            <p className="text-xs text-[var(--vt-text-tertiary)]">{t.tagline}</p>
          </div>
        </div>
        {error && (
          <p className="rounded-lg border border-[var(--vt-status-danger)]/40 bg-[var(--vt-status-danger)]/10 px-3 py-2 text-xs text-[var(--vt-status-danger)]">
            {error}
          </p>
        )}
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.username}</label>
            <input className="vt-input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.password}</label>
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
  const [tags, setTags] = useState<string[]>([]);
  const [nameTouched, setNameTouched] = useState(false);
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
        tags,
        startUrl: startUrl.trim(),
        start: startNow,
      });
      toast(t.browserCreated, "success");
      onClose();
      await onCreated();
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
          <button type="button" className="vt-btn vt-btn-ghost h-8 w-8 p-0" disabled={busy} onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3.5">
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.name}</label>
            <input className="vt-input" required autoFocus placeholder="us-shop-01" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => setNameTouched(true)} aria-invalid={nameTouched && !name.trim()} />
            {nameTouched && !name.trim() && <p className="vt-field-error">{t.nameRequired}</p>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.timezone}</label>
              <TimezoneSelect value={timezone} onChange={setTimezone} locale={locale} />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.language}</label>
              <LanguageSelect value={lang} onChange={setLang} locale={locale} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.tags} · {t.optional}</label>
            <TagInput value={tags} onChange={setTags} placeholder="amazon" />
            <p className="vt-field-hint">{t.tagsHint}</p>
          </div>
          <AdvancedSection label={t.advancedSettings}>
            <div>
              <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.proxy}</label>
              <input className="vt-input font-mono text-xs" placeholder="socks5://user:pass@host:1080" value={proxy} onChange={(e) => setProxy(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">{t.startUrl} · {t.optional}</label>
              <input className="vt-input font-mono text-xs" placeholder="https://example.com" value={startUrl} onChange={(e) => setStartUrl(e.target.value)} />
            </div>
          </AdvancedSection>
          <label className="flex items-center gap-2 text-xs text-[var(--vt-text-secondary)]">
            <input type="checkbox" checked={startNow} onChange={(e) => setStartNow(e.target.checked)} />
            {t.startImmediately}
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="vt-btn vt-btn-outline" disabled={busy} onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="vt-btn vt-btn-primary" disabled={busy || !name.trim()} aria-busy={busy}>
            {busy ? (
              <span className="vt-spinner" aria-hidden />
            ) : (
              <Plus className="h-4 w-4" />
            )}{" "}
            {busy ? t.creating : t.create}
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
  const [page, setPageState] = useState<"browsers" | "audit">("browsers");
  const [visited, setVisited] = useState<Record<"browsers" | "audit", boolean>>({
    browsers: true,
    audit: false,
  });
  const setPage = (next: "browsers" | "audit") => {
    setPageState(next);
    setVisited((prev) => (prev[next] ? prev : { ...prev, [next]: true }));
  };
  const [viewMode, setViewMode] = useState<"grid" | "list">(() =>
    localStorage.getItem("veltab-view") === "list" ? "list" : "grid",
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "running" | "automation" | "human" | "stopped">("all");
  const [creating, setCreating] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<
    | { kind: "backup" }
    | { kind: "restore"; file: File }
    | { kind: "delete"; profile: Profile }
    | { kind: "deleteBatch" }
    | null
  >(null);
  const [dialogPassword, setDialogPassword] = useState("");
  const [dialogOverwrite, setDialogOverwrite] = useState(false);
  const [dialogBusy, setDialogBusy] = useState(false);
  const { toast, toastState, dismissToast } = useToast();
  const [thumbTick, setThumbTick] = useState(0);
  // Running cards show a live screenshot, refreshed periodically.
  useEffect(() => {
    const timer = setInterval(() => setThumbTick((v) => v + 1), 15000);
    return () => clearInterval(timer);
  }, []);
  const restoreRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    localStorage.setItem("veltab-view", viewMode);
  }, [viewMode]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setLangMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setLangMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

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
      toast(err instanceof Error ? err.message : t.loadFailed, "error");
    }
  }, [user, toast, t]);

  useEffect(() => {
    setCheckedIds((prev) => {
      const kept = new Set([...prev].filter((id) => profiles.some((p) => p.id === id)));
      return kept.size === prev.size ? prev : kept;
    });
  }, [profiles]);

  useEffect(() => {
    if (!user) return;
    void refresh();
    const t = setInterval(refresh, 8000);
    return () => clearInterval(t);
  }, [user, refresh]);

  if (user === undefined) {
    return <div className="flex min-h-screen items-center justify-center text-xs text-[var(--vt-text-tertiary)]">{t.loading}</div>;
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

  const openDialog = (next: NonNullable<typeof dialog>) => {
    setDialogPassword("");
    setDialogOverwrite(false);
    setDialog(next);
  };

  const submitDialog = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!dialog) return;
    setDialogBusy(true);
    try {
      if (dialog.kind === "backup") {
        const pwd = dialogPassword;
        const blob = pwd ? await api.backupEncrypted(pwd) : await api.backupPlain();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `veltab-backup-${new Date().toISOString().slice(0, 10)}.tar.gz${pwd ? ".enc" : ""}`;
        a.click();
        URL.revokeObjectURL(a.href);
        toast(t.backupDownloaded, "success");
      } else if (dialog.kind === "restore") {
        const result = await api.restore(dialog.file, dialogPassword, dialogOverwrite);
        await refresh();
        if (Array.isArray(result?.restored) && Array.isArray(result?.skipped)) {
          toast(t.backupResult(result.restored.length, result.skipped.length), "success");
        } else {
          toast(t.backupRestored, "success");
        }
      } else if (dialog.kind === "deleteBatch") {
        const res = await api.batch("delete", [...checkedIds]);
        await refresh();
        const failed = (res.results ?? []).filter((r) => !r.ok);
        // Keep failures (e.g. still running) selected, drop the rest.
        setCheckedIds(new Set(failed.map((r) => r.id)));
        if (failed.length) {
          toast(failed.map((r) => r.error ?? r.id).join("; "), "error");
        }
      } else {
        await api.deleteProfile(dialog.profile.id, true);
        await refresh();
      }
      setDialog(null);
    } catch (err) {
      const fallback =
        dialog.kind === "backup"
          ? t.backupFailed
          : dialog.kind === "restore"
            ? t.restoreFailed
            : t.actionFailed;
      toast(err instanceof Error ? err.message : fallback, "error");
    } finally {
      setDialogBusy(false);
    }
  };

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runBatch = async (action: "start" | "stop") => {
    try {
      const res = await api.batch(action, [...checkedIds]);
      await refresh();
      const failed = (res.results ?? []).filter((r) => !r.ok);
      if (failed.length) {
        toast(failed[0].error ?? t.actionFailed, "error");
      } else {
        setCheckedIds(new Set());
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : t.actionFailed, "error");
    }
  };

  const nav = (
    isAdmin
      ? [
          ["browsers", t.browsers, Globe],
          ["audit", t.audit, Shield],
        ]
      : [["browsers", t.browsers, Globe]]
  ) as ReadonlyArray<["browsers" | "audit", string, typeof Globe]>;

  const initials = (user.username.slice(0, 2) || "VT").toUpperCase();
  const runningCount = profiles.filter((p) => p.running).length;

  return (
    <div className="vt-shell">
      <aside className="vt-sidebar">
        <div className="vt-brand">
          <BrandMark size={26} />
          <span>Veltab</span>
          <span className="vt-brand-badge">OSS</span>
        </div>
        <nav aria-label={t.browsers}>
          {nav.map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              aria-current={page === key ? "page" : undefined}
              className={`vt-nav-item ${page === key ? "active" : ""}`}
              onClick={() => {
                setSelectedId(null);
                setPage(key);
              }}
            >
              <Icon /> {label}
            </button>
          ))}
        </nav>

        {isAdmin && (
          <div className="mt-4 space-y-1 border-t border-[var(--vt-border-default)] pt-4">
            <button type="button" className="vt-nav-item" onClick={() => openDialog({ kind: "backup" })}>
              <Download /> {t.backup}
            </button>
            <input
              ref={restoreRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) openDialog({ kind: "restore", file: f });
              }}
            />
            <button type="button" className="vt-nav-item" onClick={() => restoreRef.current?.click()}>
              <Upload /> {t.restore}
            </button>
          </div>
        )}

        <div className="vt-sidebar-foot relative" ref={userMenuRef}>
          <button
            type="button"
            className="vt-user-row"
            onClick={() => {
              setMenuOpen((prev) => !prev);
              setLangMenuOpen(false);
            }}
          >
            <span className="vt-user-avatar" aria-hidden="true">
              {initials}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium leading-tight">
                {user.username}
              </span>
              <span className="block truncate text-[12px] leading-tight text-[var(--vt-text-tertiary)]">
                {user.role}
              </span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--vt-text-tertiary)]" />
          </button>

          {menuOpen && (
            <div className="vt-elevated absolute bottom-full left-1 right-1 z-50 mb-2 p-1 shadow-lg">
              <button
                type="button"
                className="flex w-full items-center justify-between rounded px-2.5 py-2 text-left text-xs hover:bg-[var(--vt-bg-muted)]"
                onClick={() => setLangMenuOpen((prev) => !prev)}
              >
                <span className="flex items-center gap-2">
                  <Globe className="h-3.5 w-3.5" /> {t.switchLanguageLabel}
                </span>
                <ChevronRight className="h-3.5 w-3.5 text-[var(--vt-text-tertiary)]" />
              </button>
              {langMenuOpen && (
                <div className="my-1 border-y border-[var(--vt-border-default)] py-1">
                  {LOCALE_OPTIONS.map((opt) => (
                    <button
                      key={opt.code}
                      type="button"
                      onClick={() => {
                        setLocale(opt.code);
                        setMenuOpen(false);
                        setLangMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded px-3 py-1.5 text-left text-xs hover:bg-[var(--vt-bg-muted)] ${
                        opt.code === locale ? "font-medium" : ""
                      }`}
                    >
                      <span>{opt.label}</span>
                      {opt.code === locale && <Check className="h-3.5 w-3.5" />}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-xs hover:bg-[var(--vt-bg-muted)]"
                onClick={() => {
                  setExplicitTheme(true);
                  setTheme((prev) => (prev === "dark" ? "light" : "dark"));
                }}
              >
                {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                {t.theme}
              </button>
              <div className="my-1 border-t border-[var(--vt-border-default)]" />
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-xs text-[var(--vt-status-danger)] hover:bg-[var(--vt-bg-muted)]"
                onClick={async () => {
                  await api.logout();
                  setUser(null);
                }}
              >
                <LogOut className="h-3.5 w-3.5" /> {t.signOut}
              </button>
            </div>
          )}
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <div className="vt-mobile-top">
          <span className="flex items-center gap-2 font-semibold">
            <BrandMark size={28} /> Veltab
          </span>
          <span className="flex-1" />
          <LocaleSwitcher locale={locale} onChange={setLocale} />
          <button
            type="button"
            className="vt-btn vt-btn-ghost h-8 w-8 p-0"
            onClick={() => {
              setExplicitTheme(true);
              setTheme((prev) => (prev === "dark" ? "light" : "dark"));
            }}
            title={t.theme}
          >
            {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>

        <main className="vt-main">
          {selectedProfile ? (
            <BrowserDetail
              profile={selectedProfile}
              canOperate={canOperate}
              locale={locale}
              toast={toast}
              onBack={() => setSelectedId(null)}
              onChanged={refresh}
            />
          ) : (
            <>
              {visited.audit && isAdmin && (
                <div className={page === "audit" ? undefined : "hidden"}>
                  <AuditView locale={locale} toast={toast} />
                </div>
              )}
              <div className={page === "browsers" ? "space-y-5" : "hidden"}>
                <div className="flex flex-wrap items-center gap-3">
                  <div>
                    <h1 className="vt-page-title">{t.browsers}</h1>
                    <p className="mt-1 text-xs text-[var(--vt-text-secondary)]">
                      {t.summary(profiles.length, runningCount)}
                    </p>
                  </div>
                  <span className="flex-1" />
                  {canOperate && (
                    <div className="flex items-center gap-2">
                      {runningCount > 0 && (
                        <button
                          type="button"
                          className="vt-btn vt-btn-outline h-9 px-3 text-xs"
                          onClick={async () => {
                            try {
                              await api.batch("stop");
                              await refresh();
                            } catch (err) {
                              toast(err instanceof Error ? err.message : t.actionFailed, "error");
                            }
                          }}
                        >
                          <Square className="h-3.5 w-3.5" /> {t.stopAll}
                        </button>
                      )}
                      <button type="button" className="vt-btn vt-btn-primary h-9 px-4" onClick={() => setCreating(true)}>
                        <Plus className="h-4 w-4" /> {t.newBrowser}
                      </button>
                    </div>
                  )}
                </div>

                {/* Toolbar */}
                <div className="flex flex-wrap items-center gap-3">
                  <div className="relative min-w-56 flex-1 max-w-md">
                    <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--vt-text-tertiary)]" />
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
                  <div className="inline-flex rounded-lg border border-[var(--vt-border-default)] p-0.5">
                    <button
                      type="button"
                      className={`vt-btn h-7 px-2.5 text-xs ${viewMode === "grid" ? "vt-btn-primary" : "vt-btn-ghost"}`}
                      onClick={() => setViewMode("grid")}
                      title={t.grid}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      className={`vt-btn h-7 px-2.5 text-xs ${viewMode === "list" ? "vt-btn-primary" : "vt-btn-ghost"}`}
                      onClick={() => setViewMode("list")}
                      title={t.list}
                    >
                      <List className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {canOperate && checkedIds.size > 0 && (
                  <div className="vt-card flex flex-wrap items-center gap-2 px-4 py-2.5">
                    <span className="text-xs font-medium">{t.selectedCount(checkedIds.size)}</span>
                    <button type="button" className="vt-btn vt-btn-primary h-8 px-3 text-xs" onClick={() => void runBatch("start")}>
                      <Play className="h-3.5 w-3.5" /> {t.startSelected}
                    </button>
                    <button type="button" className="vt-btn vt-btn-outline h-8 px-3 text-xs" onClick={() => void runBatch("stop")}>
                      <Square className="h-3.5 w-3.5" /> {t.stopSelected}
                    </button>
                    <button type="button" className="vt-btn vt-btn-outline h-8 px-3 text-xs" onClick={() => openDialog({ kind: "deleteBatch" })}>
                      <Trash2 className="h-3.5 w-3.5" /> {t.deleteSelected}
                    </button>
                    <button type="button" className="vt-btn vt-btn-ghost h-8 px-3 text-xs" onClick={() => setCheckedIds(new Set())}>
                      {t.clearSelection}
                    </button>
                  </div>
                )}

                {/* Grid / List */}
                {!visible.length ? (
                  <div className="vt-card flex flex-col items-center justify-center gap-3 py-16 text-center">
                    <Monitor className="h-10 w-10 text-[var(--vt-text-tertiary)]" />
                    <p className="text-sm font-medium">{t.noProfilesTitle}</p>
                    <p className="max-w-sm text-xs text-[var(--vt-text-secondary)]">
                      {t.noProfilesDesc}
                    </p>
                    {canOperate && (
                      <button type="button" className="vt-btn vt-btn-primary mt-1" onClick={() => setCreating(true)}>
                        <Plus className="h-4 w-4" /> {t.newBrowser}
                      </button>
                    )}
                  </div>
                ) : viewMode === "list" ? (
                  <div className="vt-card overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[var(--vt-border-default)] text-[var(--vt-text-tertiary)]">
                          {canOperate && (
                            <th className="w-10 px-4 py-2.5">
                              <input
                                type="checkbox"
                                aria-label={t.selectAll}
                                checked={visible.length > 0 && visible.every((p) => checkedIds.has(p.id))}
                                onChange={(e) =>
                                  setCheckedIds((prev) => {
                                    const next = new Set(prev);
                                    for (const p of visible) {
                                      if (e.target.checked) next.add(p.id);
                                      else next.delete(p.id);
                                    }
                                    return next;
                                  })
                                }
                              />
                            </th>
                          )}
                          <th className="px-4 py-2.5 font-medium">{t.name}</th>
                          <th className="px-4 py-2.5 font-medium">{t.statusInfo}</th>
                          <th className="px-4 py-2.5 font-medium">{t.timezone} / {t.language}</th>
                          <th className="px-4 py-2.5 font-medium">{t.proxy}</th>
                          <th className="px-4 py-2.5 text-right font-medium">{t.action}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--vt-border-default)]">
                        {visible.map((p) => (
                          <tr key={p.id} className="hover:bg-[var(--vt-bg-muted)]/40">
                            {canOperate && (
                              <td className="px-4 py-3">
                                <input
                                  type="checkbox"
                                  aria-label={p.name}
                                  checked={checkedIds.has(p.id)}
                                  onChange={() => toggleChecked(p.id)}
                                />
                              </td>
                            )}
                            <td className="px-4 py-3">
                              <button
                                type="button"
                                className="font-mono font-semibold hover:text-[var(--vt-brand)]"
                                onClick={() => setSelectedId(p.id)}
                              >
                                {p.name}
                              </button>
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`vt-pill ${
                                  !p.running
                                    ? ""
                                    : p.controller === "human"
                                      ? "vt-pill-warn"
                                      : "vt-pill-running"
                                }`}
                              >
                                {!p.running
                                  ? t.stopped
                                  : p.controller === "human"
                                    ? t.humanControl
                                    : p.controller === "automation"
                                      ? t.aiOperating
                                      : t.running}
                              </span>
                            </td>
                            <td className="px-4 py-3 font-mono text-[var(--vt-text-secondary)]">
                              {p.timezone} · {p.lang}
                            </td>
                            <td className="max-w-52 truncate px-4 py-3 font-mono text-[var(--vt-text-secondary)]">
                              {p.proxy || t.direct}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                {p.running ? (
                                  <>
                                    <button type="button" className="vt-btn vt-btn-outline h-7 px-2 text-xs" onClick={() => setSelectedId(p.id)}>
                                      {t.watch}
                                    </button>
                                    {canOperate && (
                                      <button
                                        type="button"
                                        className="vt-btn vt-btn-danger h-7 px-2 text-xs"
                                        onClick={async () => {
                                          await api.action(p.id, "stop");
                                          await refresh();
                                        }}
                                      >
                                        <Square className="h-3 w-3" />
                                      </button>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    {canOperate && (
                                      <button
                                        type="button"
                                        className="vt-btn vt-btn-primary h-7 px-2.5 text-xs"
                                        onClick={async () => {
                                          await api.action(p.id, "start");
                                          await refresh();
                                        }}
                                      >
                                        <Play className="h-3 w-3" /> {t.start}
                                      </button>
                                    )}
                                    <button type="button" className="vt-btn vt-btn-outline h-7 px-2 text-xs" onClick={() => setSelectedId(p.id)}>
                                      {t.detail}
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {visible.map((p) => (
                      <div key={p.id} className="vt-card flex flex-col overflow-hidden transition-colors hover:border-[var(--vt-brand)]/50">
                        <div
                          className="relative aspect-video cursor-pointer bg-[var(--vt-bg-muted)]"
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
                              <Monitor className="h-8 w-8 text-[var(--vt-text-tertiary)]/50" />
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
                            <span className="flex min-w-0 items-center gap-2">
                              {canOperate && (
                                <input
                                  type="checkbox"
                                  aria-label={p.name}
                                  checked={checkedIds.has(p.id)}
                                  onChange={() => toggleChecked(p.id)}
                                />
                              )}
                              <button
                                type="button"
                                className="truncate text-left font-mono text-sm font-semibold hover:text-[var(--vt-brand)]"
                                onClick={() => setSelectedId(p.id)}
                              >
                                {p.name}
                              </button>
                            </span>
                            <span className="shrink-0 font-mono text-[11px] text-[var(--vt-text-tertiary)]">#{p.seed}</span>
                          </div>
                          <p className="truncate font-mono text-xs text-[var(--vt-text-secondary)]">
                            {p.proxy || t.direct} · {p.timezone} · {p.lang}
                          </p>
                          <span className="flex-1" />
                          <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--vt-border-default)] pt-3">
                            {p.running ? (
                              <>
                                <button type="button" className="vt-btn vt-btn-outline h-8 px-2.5 text-xs" onClick={() => setSelectedId(p.id)}>
                                  <Eye className="h-3.5 w-3.5" /> {t.watch}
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
                                        toast(err instanceof Error ? err.message : t.actionFailed, "error");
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
                                        toast(err instanceof Error ? err.message : t.failed, "error");
                                      }
                                    }}
                                  >
                                    <Play className="h-3.5 w-3.5" /> {t.start}
                                  </button>
                                )}
                                <button type="button" className="vt-btn vt-btn-outline h-8 px-2.5 text-xs" onClick={() => setSelectedId(p.id)}>
                                  {t.detail}
                                </button>
                                <span className="flex-1" />
                                {canOperate && (
                                  <>
                                    <button
                                      type="button"
                                      className="vt-btn vt-btn-outline h-8 px-2 text-xs"
                                      title={t.clone}
                                      onClick={async () => {
                                        try {
                                          await api.clone(p.id, `${p.name}-copy`);
                                          await refresh();
                                          toast(t.cloned, "success");
                                        } catch (err) {
                                          toast(err instanceof Error ? err.message : t.cloneFailed, "error");
                                        }
                                      }}
                                    >
                                      <Copy className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      className="vt-btn vt-btn-danger h-8 px-2 text-xs"
                                      onClick={() => openDialog({ kind: "delete", profile: p })}
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </>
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
            </>
          )}
        </main>

        <nav className="vt-tabbar" aria-label={t.browsers}>
          {nav.map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              className={page === key ? "active" : undefined}
              onClick={() => {
                setSelectedId(null);
                setPage(key);
              }}
            >
              <Icon />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      </div>

      {creating && (
        <CreateModal
          locale={locale}
          onClose={() => setCreating(false)}
          onCreated={refresh}
          toast={toast}
        />
      )}

      <ConfirmDialog
        open={dialog?.kind === "delete" || dialog?.kind === "deleteBatch"}
        title={
          dialog?.kind === "delete"
            ? t.confirmDeleteProfile(dialog.profile.name)
            : dialog?.kind === "deleteBatch"
              ? t.confirmDeleteSelected(checkedIds.size)
              : ""
        }
        description={t.deleteProfileBody}
        confirmLabel={dialogBusy ? t.deleting : t.delete}
        cancelLabel={t.cancel}
        busy={dialogBusy}
        onConfirm={() => void submitDialog()}
        onClose={() => setDialog(null)}
      />

      {dialog && dialog.kind !== "delete" && dialog.kind !== "deleteBatch" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <form onSubmit={submitDialog} className="vt-elevated w-full max-w-md space-y-4 p-6">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">
                {dialog.kind === "backup" ? t.exportBackup : t.importBackup}
              </h2>
              <button type="button" className="vt-btn vt-btn-ghost h-8 w-8 p-0" onClick={() => setDialog(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
                {dialog.kind === "restore" && (
                  <p className="truncate font-mono text-xs text-[var(--vt-text-secondary)]">
                    {dialog.file.name}
                  </p>
                )}
                <div>
                  <label className="mb-1 block text-xs text-[var(--vt-text-secondary)]">
                    {t.backupPassword}
                  </label>
                  <input
                    className="vt-input"
                    type="password"
                    autoComplete="off"
                    value={dialogPassword}
                    onChange={(e) => setDialogPassword(e.target.value)}
                  />
                  <p className="mt-1 text-xs text-[var(--vt-text-tertiary)]">
                    {dialog.kind === "backup" ? t.backupPasswordHint : t.restorePasswordHint}
                  </p>
                </div>
                {dialog.kind === "restore" && (
                  <label className="flex items-start gap-2 text-xs text-[var(--vt-text-secondary)]">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={dialogOverwrite}
                      onChange={(e) => setDialogOverwrite(e.target.checked)}
                    />
                    <span>
                      {t.overwriteExisting}
                      <span className="block text-[var(--vt-text-tertiary)]">{t.overwriteHint}</span>
                    </span>
                  </label>
                )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="vt-btn vt-btn-outline" onClick={() => setDialog(null)}>
                {t.cancel}
              </button>
              <button
                type="submit"
                className="vt-btn vt-btn-primary"
                disabled={dialogBusy}
              >
                {dialog.kind === "backup" ? t.exportBackup : t.importBackup}
              </button>
            </div>
          </form>
        </div>
      )}

      <Toast state={toastState} onDismiss={dismissToast} />
    </div>
  );
}
