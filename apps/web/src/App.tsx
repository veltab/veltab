import { Globe, Palette as PaletteIcon, Shield } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { BrandBlock } from "@/components/brand";
import { FirstPaint, LazyFallback } from "@/components/first-paint";
const Palette = lazy(() =>
  import("@/components/palette").then((m) => ({ default: m.Palette })),
);
import { api, ApiError } from "@/lib/api";
import { browserAdapter } from "@/lib/adapter";
import { usePageRouting, type Page } from "@/lib/use-page-routing";
import { useSession } from "@/lib/use-session";
import { useTheme } from "@/lib/use-theme";
import {
  BackupSidebarExtra,
  BrowsersPage,
  type BackupDialogState,
} from "@/pages/browsers-page";
import { LoginScreen } from "@/pages/login-screen";
import type { BrowserProfile } from "@veltab/console/adapter";
import {
  AppShell,
  type ShellNavGroup,
  type ShellNavItem,
} from "@veltab/console/app-shell";
import { clearBrowserListCache } from "@veltab/console/browser-list";
import { initialLocale, messages, type Locale } from "@veltab/console/i18n";
import { Toast, useToast } from "@veltab/console/toast";

// Route-level code splits: gallery and audit are not on the
// first-paint path, so they load on demand.
const DesignSystemGallery = lazy(() =>
  import("@veltab/console/design-system").then((m) => ({
    default: m.DesignSystemGallery,
  })),
);
const AuditPage = lazy(() =>
  import("@veltab/console/audit-page").then((m) => ({
    default: m.AuditPage,
  })),
);

export default function App() {
  const { theme, setTheme } = useTheme();
  const [locale, setLocale] = useState<Locale>(() => initialLocale());
  const t = messages(locale);
  const routing = usePageRouting();
  const { page, visited, navigating } = routing;
  const { user, setUser, meError, loadMe } = useSession(
    locale,
    routing.pulseNavigating,
  );
  const [selectedId, setSelectedId] = useState<string | null>(
    () => routing.initialBrowserId,
  );
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [creating, setCreating] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [backupDialog, setBackupDialog] = useState<BackupDialogState>(null);
  const restoreRef = useRef<HTMLInputElement>(null);
  const { toast, toastState, dismissToast } = useToast();

  useEffect(() => {
    document.documentElement.lang = locale;
    localStorage.setItem("veltab-locale", locale);
  }, [locale]);

  const onProfilesChange = useCallback((next: BrowserProfile[]) => {
    setProfiles(next);
  }, []);
  const onLoadError = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) {
        clearBrowserListCache(browserAdapter);
        setUser(null);
      }
    },
    [setUser],
  );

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
        <LoginScreen locale={locale} onLocaleChange={setLocale} onLoggedIn={loadMe} />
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
    { key: "design-system", label: t.designSystem, icon: PaletteIcon },
  ];
  const groups: ShellNavGroup[] = [
    { label: t.navGroupWorkspace, items: nav.filter((i) => i.key !== "design-system") },
    { items: nav.filter((i) => i.key === "design-system") },
  ];
  const bumpReload = () => setReloadKey((n) => n + 1);
  const navigate = (key: string) => {
    const next = key as Page;
    if (page !== next && !(page === "browsers" && selectedId))
      routing.pageScrollRef.current[page] = window.scrollY;
    if (!visited[next]) routing.pulseNavigating();
    setSelectedId(null);
    routing.setPage(next);
    routing.restoreScroll(
      page === next && !selectedId
        ? 0
        : next === "browsers"
          ? routing.listScrollRef.current
          : (routing.pageScrollRef.current[next] ?? 0),
    );
  };
  const openBrowser = (profile: BrowserProfile) => {
    if (!selectedId && page === "browsers")
      routing.listScrollRef.current = window.scrollY;
    routing.setPage("browsers");
    setSelectedId(profile.id);
    routing.restoreScroll(0);
  };
  const closeBrowser = () => {
    setSelectedId(null);
    bumpReload();
    routing.restoreScroll(routing.listScrollRef.current);
  };

  return (
    <>
      <AppShell
        brand={<BrandBlock />}
        groups={groups}
        activeKey={page}
        onNavigate={navigate}
        user={{ name: user.username, detail: user.role }}
        locale={locale}
        onLocaleChange={setLocale}
        theme={theme}
        onThemeChange={setTheme}
        navigating={navigating}
        focus={selectedId !== null}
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
            <BackupSidebarExtra
              locale={locale}
              restoreRef={restoreRef}
              onExport={() => setBackupDialog({ mode: "export" })}
              onImportFile={(file) => setBackupDialog({ mode: "import", file })}
            />
          ) : undefined
        }
        pages={[
          {
            key: "browsers",
            node: (
              <BrowsersPage
                adapter={browserAdapter}
                locale={locale}
                canOperate={canOperate}
                toast={toast}
                reloadKey={reloadKey}
                selectedId={selectedId}
                profiles={profiles}
                creating={creating}
                backupDialog={backupDialog}
                active={page === "browsers" && !selectedId}
                onCreate={canOperate ? () => setCreating(true) : undefined}
                onCloseCreate={() => setCreating(false)}
                onCreated={bumpReload}
                onOpen={openBrowser}
                onCloseDetail={closeBrowser}
                onProfilesChange={onProfilesChange}
                onLoadError={onLoadError}
                onCloseBackup={() => setBackupDialog(null)}
                onImported={bumpReload}
              />
            ),
          },
          ...(visited.audit && isAdmin
            ? [
                {
                  key: "audit",
                  node: (
                    <Suspense fallback={<LazyFallback />}>
                      <AuditPage
                        adapter={browserAdapter}
                        locale={locale}
                        toast={toast}
                      />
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
      <Suspense fallback={null}>
        <Palette
          locale={locale}
          nav={nav}
          browsers={profiles}
          currentId={selectedId}
          canOperate={canOperate}
          toast={toast}
          onNavigate={navigate}
          onCreate={canOperate ? () => setCreating(true) : undefined}
          onOpenBrowser={openBrowser}
          onMutated={bumpReload}
        />
      </Suspense>
      <Toast state={toastState} onDismiss={dismissToast} theme={theme} />
    </>
  );
}
