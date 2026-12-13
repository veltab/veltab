import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import { Card, CardContent } from "@veltab/ui/components/ui/card";
import { Input } from "@veltab/ui/components/ui/input";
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
import { useCallback, useEffect, useRef, useState } from "react";
import { AuditView } from "@/components/admin-views";
import { BrandMark } from "@/components/brand";
import { api, ApiError, type User } from "@/lib/api";
import { browserAdapter } from "@/lib/adapter";
import type { BrowserProfile } from "@veltab/console/adapter";
import { AppShell, type ShellNavItem } from "@veltab/console/app-shell";
import { BackupDialog } from "@veltab/console/backup-dialog";
import { BrowserDetail } from "@veltab/console/browser-detail";
import { BrowserList } from "@veltab/console/browser-list";
import { CommandPalette } from "@veltab/console/command-palette";
import { CreateBrowserDialog } from "@veltab/console/create-browser-dialog";
import { DesignSystemGallery } from "@veltab/console/design-system";
import {
  initialLocale,
  messages,
  type Locale,
} from "@veltab/console/i18n";
import { LocaleSwitcher } from "@veltab/console/locale-select";
import { Toast, useToast } from "@veltab/console/toast";

type Page = "browsers" | "audit" | "design-system";

function pageFromHash(): Page {
  return window.location.hash.replace(/^#\/?/, "") === "design-system"
    ? "design-system"
    : "browsers";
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

  const onProfilesChange = useCallback((next: BrowserProfile[]) => {
    setProfiles(next);
  }, []);
  const onLoadError = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) setUser(null);
  }, []);

  if (user === undefined) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background text-xs text-muted-foreground">
        {t.loading}
      </div>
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
  const navigate = (key: string) => {
    setSelectedId(null);
    setPage(key as Page);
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
        onSignOut={async () => {
          await api.logout();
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
                    onOpen={(profile) => setSelectedId(profile.id)}
                    onProfilesChange={onProfilesChange}
                    onLoadError={onLoadError}
                  />
                </div>
                {selectedId && (
                  <BrowserDetail
                    adapter={browserAdapter}
                    locale={locale}
                    profileId={selectedId}
                    canOperate={canOperate}
                    toast={toast}
                    onBack={() => {
                      setSelectedId(null);
                      bumpReload();
                    }}
                  />
                )}
              </>
            ),
          },
          ...(visited.audit && isAdmin
            ? [
                {
                  key: "audit",
                  node: <AuditView locale={locale} toast={toast} />,
                },
              ]
            : []),
          ...(visited["design-system"]
            ? [
                {
                  key: "design-system",
                  node: (
                    <DesignSystemGallery
                      locale={locale}
                      theme={theme}
                      onThemeChange={setTheme}
                    />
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
          onOpenBrowser: (profile) => {
            setPage("browsers");
            setSelectedId(profile.id);
          },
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
        <BackupDialog
          adapter={browserAdapter}
          locale={locale}
          mode={backupDialog.mode}
          file={backupDialog.mode === "import" ? backupDialog.file : undefined}
          toast={toast}
          onClose={() => setBackupDialog(null)}
          onImported={bumpReload}
        />
      )}
      <Toast state={toastState} onDismiss={dismissToast} theme={theme} />
    </>
  );
}
