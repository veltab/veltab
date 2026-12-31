import { Bell, Globe, KeyRound, Lock, Network, Palette as PaletteIcon, Settings, Shield } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { BrandBlock } from "@/components/brand";
import { FirstPaint, LazyFallback } from "@/components/first-paint";
import { api } from "@/lib/api";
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
import {
  ConsoleApp,
  useConsoleApp,
} from "@veltab/console/console-app";
import { initialLocale, messages, type Locale } from "@veltab/console/i18n";
import { Toast, useToast } from "@veltab/console/toast";
import { clearBrowserListCache } from "@veltab/console/browser-list";
import type { BrowserProfile } from "@veltab/console/adapter";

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
const ProxiesPage = lazy(() =>
  import("@veltab/console/proxies-page").then((m) => ({
    default: m.ProxiesPage,
  })),
);
const ApiKeysPage = lazy(() =>
  import("@veltab/console/api-keys-page").then((m) => ({
    default: m.ApiKeysPage,

  })),
);
const NotificationsPage = lazy(() =>
  import("@/pages/notifications-page").then((m) => ({
    default: m.NotificationsPage,
  })),
);
const AccountPage = lazy(() =>
  import("@/pages/account-page").then((m) => ({
    default: m.AccountPage,
  })),
);
const VaultPage = lazy(() =>
  import("@veltab/console/vault-page").then((m) => ({
    default: m.VaultPage,

  })),
);

export default function App() {
  const {
    theme,
    setTheme,
    mode: themeMode,
    setMode: setThemeMode,
  } = useTheme();
  const [locale, setLocale] = useState<Locale>(() => initialLocale());
  const routing = usePageRouting();
  const { page, visited, navigating } = routing;
  const { user, setUser, meError, loadMe } = useSession(locale, routing.pulseNavigating);
  // The open browser is routing state: it lives in the URL
  // (/browsers/<id>[/<view>]) so deep links, Back and Forward
  // restore it exactly.
  const selectedId = routing.browserId;
  const setSelectedId = routing.setBrowserId;
  const [backupDialog, setBackupDialog] = useState<BackupDialogState>(null);
  const restoreRef = useRef<HTMLInputElement>(null);
  const { toast, toastState, dismissToast } = useToast();

  useEffect(() => {
    document.documentElement.lang = locale;
    localStorage.setItem("veltab-locale", locale);
  }, [locale]);

  // Sidebar count badges, mirroring the cloud console (plain muted
  // numerals). Refreshed whenever the page changes.
  const [counts, setCounts] = useState<{
    profiles?: number;
    proxies?: number;
    keys?: number;
    vault?: number;
  }>({});
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = async () => {
      const [profiles, proxies, keys, vault] = await Promise.allSettled([
        browserAdapter.list({}),
        browserAdapter.listProxies
          ? browserAdapter.listProxies()
          : Promise.reject(new Error("unsupported")),
        browserAdapter.apiKeys
          ? browserAdapter.apiKeys.list({ includeRevoked: true })
          : Promise.reject(new Error("unsupported")),
        browserAdapter.listAllVaultEntries
          ? browserAdapter.listAllVaultEntries()
          : Promise.reject(new Error("unsupported")),
      ]);
      if (cancelled) return;
      setCounts({
        profiles:
          profiles.status === "fulfilled"
            ? (profiles.value.totalSize ?? profiles.value.profiles.length)
            : undefined,
        proxies: proxies.status === "fulfilled" ? proxies.value.length : undefined,
        keys:
          keys.status === "fulfilled"
            ? keys.value.apiKeys.filter((k) => k.state !== "revoked").length
            : undefined,
        vault: vault.status === "fulfilled" ? vault.value.length : undefined,
      });
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [user, page]);
  const badge = (n?: number) => (n == null ? undefined : String(n));

  const canOperate = user != null && user.role !== "viewer";

  const onOpenBrowser = useCallback(
    (profile: BrowserProfile) => {
      if (!selectedId && page === "browsers") {
        routing.listScrollRef.current = window.scrollY;
      }
      setSelectedId(profile.id);
      routing.restoreScroll(0);
    },
    [page, routing, selectedId],
  );

  const closeBrowser = useCallback(() => {
    setSelectedId(null);
    routing.restoreScroll(routing.listScrollRef.current);
  }, [routing]);

  const navigate = (key: string) => {
    const next = key as Page;
    if (page !== next && !(page === "browsers" && selectedId)) {
      routing.pageScrollRef.current[page] = window.scrollY;
    }
    if (!visited[next]) routing.pulseNavigating();
    routing.setPage(next);
    routing.restoreScroll(
      page === next && !selectedId
        ? 0
        : next === "browsers"
          ? routing.listScrollRef.current
          : (routing.pageScrollRef.current[next] ?? 0),
    );
  };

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
  const t = messages(locale);

  return (
    <>
      <ConsoleApp
        adapter={browserAdapter}
        navGroups={[
          {
            label: t.navGroupWorkspace,
            items: [
              { key: "browsers", label: t.browsers, icon: Globe, badge: badge(counts.profiles) },
              { key: "proxies", label: t.proxies, icon: Network, badge: badge(counts.proxies) },
            ],
          },
          {
            label: t.navGroupAccess,
            items: [
              ...(isAdmin
                ? [{ key: "api-keys", label: t.apiKeys, icon: KeyRound, badge: badge(counts.keys) }]
                : []),
              { key: "vault", label: t.vault, icon: Lock, badge: badge(counts.vault) },
            ],
          },
          ...(isAdmin
            ? [
                {
                  label: t.navGroupAccount,
                  items: [{ key: "audit", label: t.audit, icon: Shield }],
                },
              ]
            : []),
        ]}
        brand={<BrandBlock />}
        user={{ name: user.username, detail: user.role }}
        canOperate={canOperate}
        locale={locale}
        onLocaleChange={setLocale}
        theme={theme}
        onThemeChange={setTheme}
        themeMode={themeMode}
        onThemeModeChange={setThemeMode}
        activeKey={page}
        onNavigate={navigate}
        userMenuItems={[
          {
            key: "account",
            label: messages(locale).accountSettings,
            icon: Settings,
            onSelect: () => navigate("account"),
          },
          {
            key: "notifications",
            label: messages(locale).notifications,
            icon: Bell,
            onSelect: () => navigate("notifications"),
          },
        ]}
        currentBrowserId={selectedId}
        onOpenBrowser={onOpenBrowser}
        onSignOut={async () => {
          await api.logout();
          clearBrowserListCache(browserAdapter);
          setSelectedId(null);
          setUser(null);
        }}
        navigating={navigating}
        focus={selectedId !== null}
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
                selectedId={selectedId}
                detailView={routing.detailView}
                backupDialog={backupDialog}
                active={page === "browsers" && !selectedId}
                onOpen={onOpenBrowser}
                onCloseDetail={closeBrowser}
                onLoadError={(error) => {
                  void error;
                }}
                onCloseBackup={() => setBackupDialog(null)}
              />
            ),
          },
          ...(visited.proxies
            ? [
                {
                  key: "proxies",
                  node: (
                    <Suspense fallback={<LazyFallback />}>
                      <ProxiesHost />
                    </Suspense>
                  ),
                },
              ]
            : []),
          ...(visited["api-keys"] && isAdmin
            ? [
                {
                  key: "api-keys",
                  node: (
                    <Suspense fallback={<LazyFallback />}>
                      <ApiKeysHost />
                    </Suspense>
                  ),
                },
              ]
            : []),
          ...(visited.vault
            ? [
                {
                  key: "vault",
                  node: (
                    <Suspense fallback={<LazyFallback />}>
                      <VaultHost />
                    </Suspense>
                  ),
                },
              ]
            : []),
          ...(visited.audit && isAdmin
            ? [
                {
                  key: "audit",
                  node: (
                    <Suspense fallback={<LazyFallback />}>
                      <AuditHost />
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
          ...(visited.notifications
            ? [
                {
                  key: "notifications",
                  node: (
                    <Suspense fallback={<LazyFallback />}>
                      <NotificationsHost />
                    </Suspense>
                  ),
                },
              ]
            : []),
          ...(visited.account
            ? [
                {
                  key: "account",
                  node: (
                    <Suspense fallback={<LazyFallback />}>
                      <AccountHost />
                    </Suspense>
                  ),
                },
              ]
            : []),
        ]}
      />
      <Toast state={toastState} onDismiss={dismissToast} theme={theme} />
    </>
  );
}

/** Audit page driven by the ConsoleApp context. */
function AuditHost() {
  const { adapter, locale, toast } = useConsoleApp();
  return <AuditPage adapter={adapter} locale={locale} toast={toast} />;
}

/** Proxies page driven by the ConsoleApp context. */
function ProxiesHost() {
  const { adapter, locale, toast, canOperate, bumpReload, openCreateWithProxy } =
    useConsoleApp();
  return (
    <ProxiesPage
      adapter={adapter}
      locale={locale}
      toast={toast}
      canOperate={canOperate}
      onBindingsChange={bumpReload}
      onCreateWithProxy={(proxy) => openCreateWithProxy(proxy.id)}
    />
  );
}

/** API keys page driven by the ConsoleApp context. */
function ApiKeysHost() {
  const { adapter, locale, toast } = useConsoleApp();
  return <ApiKeysPage adapter={adapter} locale={locale} toast={toast} />;
}

/** Notifications page driven by the ConsoleApp context. */
function NotificationsHost() {
  const { locale, toast, canOperate } = useConsoleApp();
  return <NotificationsPage locale={locale} toast={toast} canOperate={canOperate} />;
}

/** Account settings page driven by the ConsoleApp context. */
function AccountHost() {
  const { locale, toast, canOperate } = useConsoleApp();
  return <AccountPage locale={locale} toast={toast} canOperate={canOperate} />;
}

/** Secure store page driven by the ConsoleApp context. */
function VaultHost() {
  const { adapter, locale, toast } = useConsoleApp();
  return <VaultPage adapter={adapter} locale={locale} toast={toast} />;
}

