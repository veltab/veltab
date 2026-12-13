import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import { Card, CardContent } from "@veltab/ui/components/ui/card";
import { Input } from "@veltab/ui/components/ui/input";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import { Label } from "@veltab/ui/components/ui/label";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@veltab/ui/components/ui/sidebar";
import {
  Download,
  Globe,
  Loader2,
  Palette,
  Shield,
  Upload,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { BrandMark } from "@/components/brand";
import { api, ApiError, type User } from "@/lib/api";
import { browserAdapter } from "@/lib/adapter";
import type { BrowserProfile } from "@veltab/console/adapter";
import {
  AppShell,
  ShellSkeleton,
  type ShellNavItem,
} from "@veltab/console/app-shell";
import {
  BrowserList,
  clearBrowserListCache,
} from "@veltab/console/browser-list";
import { CommandPalette } from "@veltab/console/command-palette";
import { CreateBrowserDialog } from "@veltab/console/create-browser-dialog";
import {
  initialLocale,
  messages,
  type Locale,
} from "@veltab/console/i18n";
import { LocaleSwitcher } from "@veltab/console/locale-select";
import { Toast, useToast } from "@veltab/console/toast";

// Route-level code splits: gallery, detail, audit and the backup
// dialog are not on the first-paint path, so they load on demand.
const DesignSystemGallery = lazy(() =>
  import("@veltab/console/design-system").then((m) => ({
    default: m.DesignSystemGallery,
  })),
);
const BrowserDetail = lazy(() =>
  import("@veltab/console/browser-detail").then((m) => ({
    default: m.BrowserDetail,
  })),
);
const BackupDialog = lazy(() =>
  import("@veltab/console/backup-dialog").then((m) => ({
    default: m.BackupDialog,
  })),
);
const AuditView = lazy(() =>
  import("@/components/admin-views").then((m) => ({
    default: m.AuditView,
  })),
);

function LazyFallback() {
  return (
    <div className="space-y-3" aria-hidden>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-40 w-full rounded-xl" />
    </div>
  );
}

type Page = "browsers" | "audit" | "design-system";

function pageFromHash(): Page {
  return window.location.hash.replace(/^#\/?/, "") === "design-system"
    ? "design-system"
    : "browsers";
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

/**
 * First paint while /api/me is in flight: shared ShellSkeleton
 * (isomorphic to the real shell + list) instead of a blank page or
 * a login flash. It reserves its layout immediately but fades in
 * after 200ms, so a fast session check never flashes it; the page
 * background is already the canvas color via index.html. A failed
 * check keeps the frame and overlays the retry banner where the
 * page header would sit.
 */
function FirstPaint({
  locale,
  error,
  onRetry,
}: {
  locale: Locale;
  error?: string;
  onRetry?: () => void;
}) {
  const t = messages(locale);
  const visible = useDelayedVisible(!error);
  return (
    <div className="relative bg-background" aria-busy={!error}>
      <span className="sr-only" role="status">
        {error ? "" : t.loading}
      </span>
      <div
        className={`transition-opacity duration-200 motion-reduce:transition-none ${
          visible || error ? "opacity-100" : "opacity-0"
        }`}
      >
        <ShellSkeleton navItems={3} cards={6} />
      </div>
      {error && (
        <div className="absolute inset-x-0 top-14 md:top-0 md:left-60">
          <div className="mx-auto w-full max-w-6xl px-4 pt-5 sm:px-6">
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3">
              <p className="min-w-0 flex-1 text-sm text-destructive">
                {error}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onRetry}
              >
                {t.retry}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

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
    <div className="relative flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="absolute top-4 right-4">
        <LocaleSwitcher locale={locale} onChange={onLocaleChange} />
      </div>
      <Card className="w-full max-w-sm">
        <CardContent>
          <form onSubmit={submit} className="space-y-5">
            <div className="flex items-center gap-2.5">
              <BrandMark size={28} />
              <div>
                <p className="text-base font-semibold tracking-tight">
                  Veltab
                </p>
                <p className="text-xs text-muted-foreground">{t.tagline}</p>
              </div>
            </div>
            {error && (
              <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            )}
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="login-username">{t.username}</Label>
                <Input
                  id="login-username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="login-password">{t.password}</Label>
                <Input
                  id="login-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                />
              </div>
            </div>
            <Button
              type="submit"
              className="h-10 w-full"
              disabled={busy || !password}
            >
              {busy && <Loader2 className="animate-spin" />}
              {t.signIn}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

export default function App() {
  const [explicitTheme, setExplicitTheme] = useState<boolean>(() => {
    const saved = localStorage.getItem("veltab-theme");
    return saved === "light" || saved === "dark";
  });
  const [theme, setThemeState] = useState<"dark" | "light">(() => {
    // index.html sets this class before first paint; trust it so the
    // first React render matches what is already on screen.
    if (document.documentElement.classList.contains("dark")) return "dark";
    if (document.documentElement.classList.contains("light")) return "light";
    const saved = localStorage.getItem("veltab-theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia?.("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  });
  const setTheme = (next: "dark" | "light") => {
    setExplicitTheme(true);
    setThemeState(next);
  };
  const [locale, setLocale] = useState<Locale>(() => initialLocale());
  const t = messages(locale);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [meError, setMeError] = useState("");
  const meSeqRef = useRef(0);
  const localeRef = useRef(locale);
  localeRef.current = locale;
  // Scroll is window-level; keep-alive pages stay mounted but hidden,
  // so remember each surface's offset and restore it on return
  // instead of landing wherever the shorter page clamped to.
  const listScrollRef = useRef(0);
  const pageScrollRef = useRef<Partial<Record<Page, number>>>({});
  const [navigating, setNavigating] = useState(false);
  const navigatingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  // Top progress bar (AppShell `navigating`, itself delayed 150ms):
  // only for transitions that actually load — entering the shell,
  // first visit to a page. Keep-alive switches and opening a
  // browser with known list data are instant and stay bar-free.
  const pulseNavigating = useCallback(() => {
    setNavigating(true);
    if (navigatingTimerRef.current)
      clearTimeout(navigatingTimerRef.current);
    navigatingTimerRef.current = setTimeout(
      () => setNavigating(false),
      1200,
    );
  }, []);
  useEffect(
    () => () => {
      if (navigatingTimerRef.current)
        clearTimeout(navigatingTimerRef.current);
    },
    [],
  );
  const [page, setPageState] = useState<Page>(() => pageFromHash());
  const [visited, setVisited] = useState<Record<Page, boolean>>(() => ({
    browsers: true,
    audit: false,
    "design-system": pageFromHash() === "design-system",
  }));
  const setPage = useCallback((next: Page) => {
    setPageState(next);
    setVisited((prev) => (prev[next] ? prev : { ...prev, [next]: true }));
    const hash = next === "design-system" ? "#/design-system" : "";
    if (window.location.hash !== hash) {
      history.replaceState(
        null,
        "",
        hash || window.location.pathname + window.location.search,
      );
    }
  }, []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [creating, setCreating] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [backupDialog, setBackupDialog] = useState<
    { mode: "export" } | { mode: "import"; file: File } | null
  >(null);
  const restoreRef = useRef<HTMLInputElement>(null);
  const { toast, toastState, dismissToast } = useToast();

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [setPage]);

  useEffect(() => {
    if (explicitTheme || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = (e: MediaQueryListEvent) =>
      setThemeState(e.matches ? "light" : "dark");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [explicitTheme]);

  useEffect(() => {
    document.documentElement.classList.remove("dark", "light");
    document.documentElement.classList.add(theme);
    if (explicitTheme) localStorage.setItem("veltab-theme", theme);
  }, [theme, explicitTheme]);

  useEffect(() => {
    document.documentElement.lang = locale;
    localStorage.setItem("veltab-locale", locale);
  }, [locale]);

  const loadMe = useCallback(async () => {
    const seq = ++meSeqRef.current;
    setMeError("");
    try {
      // A hung /api/me must not pin the first screen on the skeleton
      // forever; 10s lands on the retry state below. (The request
      // layer itself has no timeout yet — see api.ts.)
      const res = await Promise.race([
        api.me(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("timeout")), 10000),
        ),
      ]);
      if (seq !== meSeqRef.current) return;
      setUser(res.user);
      pulseNavigating();
    } catch (err) {
      if (seq !== meSeqRef.current) return;
      // Only a real 401 means signed out. Network/timeout keeps the
      // shell frame with a retry instead of flashing the login page.
      if (err instanceof ApiError && err.status === 401) {
        clearBrowserListCache(browserAdapter);
        setUser(null);
      } else setMeError(messages(localeRef.current).loadFailed);
    }
  }, [pulseNavigating]);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  const onProfilesChange = useCallback((next: BrowserProfile[]) => {
    setProfiles(next);
  }, []);
  const onLoadError = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) {
      clearBrowserListCache(browserAdapter);
      setUser(null);
    }
  }, []);

  if (user === undefined) {
    return (
      <>
        <FirstPaint
          locale={locale}
          error={meError || undefined}
          onRetry={() => void loadMe()}
        />
        <Toast state={toastState} onDismiss={dismissToast} theme={theme} />
      </>
    );
  }
  if (user === null) {
    return (
      <>
        <LoginScreen
          locale={locale}
          onLocaleChange={setLocale}
          onLoggedIn={loadMe}
        />
        <Toast state={toastState} onDismiss={dismissToast} theme={theme} />
      </>
    );
  }

  const isAdmin = user.role === "admin";
  const canOperate = user.role !== "viewer";
  const nav: ShellNavItem[] = [
    { key: "browsers", label: t.browsers, icon: Globe },
    ...(isAdmin
      ? [{ key: "audit", label: t.audit, icon: Shield } as ShellNavItem]
      : []),
    { key: "design-system", label: t.designSystem, icon: Palette },
  ];
  const restoreScroll = (y: number) =>
    requestAnimationFrame(() => window.scrollTo(0, y));
  const navigate = (key: string) => {
    const next = key as Page;
    if (page !== next && !(page === "browsers" && selectedId))
      pageScrollRef.current[page] = window.scrollY;
    if (!visited[next]) pulseNavigating();
    setSelectedId(null);
    setPage(next);
    restoreScroll(
      page === next && !selectedId
        ? 0
        : next === "browsers"
          ? listScrollRef.current
          : (pageScrollRef.current[next] ?? 0),
    );
  };
  const openBrowser = (profile: BrowserProfile) => {
    if (!selectedId && page === "browsers")
      listScrollRef.current = window.scrollY;
    setPage("browsers");
    setSelectedId(profile.id);
    restoreScroll(0);
  };
  const closeBrowser = () => {
    setSelectedId(null);
    bumpReload();
    restoreScroll(listScrollRef.current);
  };
  const bumpReload = () => setReloadKey((n) => n + 1);
  const paletteAction = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      bumpReload();
    } catch (err) {
      toast(err instanceof Error ? err.message : t.actionFailed, "error");
    }
  };

  const brand = (
    <>
      <BrandMark size={26} />
      <span className="text-[17px] font-semibold tracking-tight group-data-[collapsible=icon]:hidden">
        Veltab
      </span>
      <Badge
        variant="secondary"
        className="group-data-[collapsible=icon]:hidden"
      >
        OSS
      </Badge>
    </>
  );

  return (
    <>
      <AppShell
        brand={brand}
        nav={nav}
        activeKey={page}
        onNavigate={navigate}
        user={{ name: user.username, detail: user.role }}
        locale={locale}
        onLocaleChange={setLocale}
        theme={theme}
        onThemeChange={setTheme}
        navigating={navigating}
        onSignOut={async () => {
          await api.logout();
          // Drop the shared list cache + host state so the next
          // account never flashes this account's browsers.
          clearBrowserListCache(browserAdapter);
          setProfiles([]);
          setSelectedId(null);
          setUser(null);
        }}
        sidebarExtra={
          isAdmin ? (
            <SidebarGroup className="border-t border-sidebar-border">
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      tooltip={t.backup}
                      onClick={() => setBackupDialog({ mode: "export" })}
                    >
                      <Download />
                      <span>{t.backup}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <input
                      ref={restoreRef}
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) setBackupDialog({ mode: "import", file: f });
                      }}
                    />
                    <SidebarMenuButton
                      tooltip={t.restore}
                      onClick={() => restoreRef.current?.click()}
                    >
                      <Upload />
                      <span>{t.restore}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ) : undefined
        }
        pages={[
          {
            key: "browsers",
            node: (
              <>
                <div className={selectedId ? "hidden" : undefined}>
                  <BrowserList
                    adapter={browserAdapter}
                    locale={locale}
                    canOperate={canOperate}
                    toast={toast}
                    reloadKey={reloadKey}
                    onCreate={
                      canOperate ? () => setCreating(true) : undefined
                    }
                    onOpen={openBrowser}
                    onProfilesChange={onProfilesChange}
                    onLoadError={onLoadError}
                  />
                </div>
                {selectedId && (
                  <Suspense fallback={<LazyFallback />}>
                  <BrowserDetail
                    adapter={browserAdapter}
                    locale={locale}
                    profileId={selectedId}
                    initialProfile={
                      profiles.find((p) => p.id === selectedId) ?? null
                    }
                    canOperate={canOperate}
                    toast={toast}
                    onBack={closeBrowser}
                  />
                  </Suspense>
                )}
              </>
            ),
          },
          ...(visited.audit && isAdmin
            ? [
                {
                  key: "audit",
                  node: (
                    <Suspense fallback={<LazyFallback />}>
                      <AuditView locale={locale} toast={toast} />
                    </Suspense>
                  ),
                },
              ]
            : []),
          ...(visited["design-system"]
            ? [
                {
                  key: "design-system",
                  node: (
                    <Suspense fallback={<LazyFallback />}>
                      <DesignSystemGallery
                        locale={locale}
                        theme={theme}
                        onThemeChange={setTheme}
                      />
                    </Suspense>
                  ),
                },
              ]
            : []),
        ]}
      />
      <CommandPalette
        locale={locale}
        nav={nav}
        browsers={profiles}
        currentId={selectedId}
        canOperate={canOperate}
        actions={{
          onNavigate: navigate,
          onCreate: canOperate ? () => setCreating(true) : undefined,
          onOpenBrowser: openBrowser,
          onStart: (profile) =>
            void paletteAction(() => browserAdapter.start(profile.id)),
          onStop: (profile) =>
            void paletteAction(() => browserAdapter.stop(profile.id)),
          onWatch: (profile) =>
            void paletteAction(async () => {
              const { url } = await browserAdapter.remoteUrl(
                profile.id,
                "watch",
              );
              window.open(url, "_blank");
            }),
          onTakeover: (profile) =>
            void paletteAction(async () => {
              const { url } = await browserAdapter.remoteUrl(
                profile.id,
                "control",
              );
              window.open(url, "_blank");
            }),
        }}
      />
      <CreateBrowserDialog
        adapter={browserAdapter}
        locale={locale}
        open={creating}
        toast={toast}
        onClose={() => setCreating(false)}
        onCreated={bumpReload}
      />
      {backupDialog && (
        <Suspense fallback={null}>
        <BackupDialog
          adapter={browserAdapter}
          locale={locale}
          mode={backupDialog.mode}
          file={backupDialog.mode === "import" ? backupDialog.file : undefined}
          toast={toast}
          onClose={() => setBackupDialog(null)}
          onImported={bumpReload}
        />
        </Suspense>
      )}
      <Toast state={toastState} onDismiss={dismissToast} theme={theme} />
    </>
  );
}
