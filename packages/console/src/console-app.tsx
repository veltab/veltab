/**
 * ConsoleApp (@veltab/console): the shared console chrome both
 * editions mount — the AppShell, the ⌘K command palette, the
 * create-browser dialog, toasts, and a context host pages consume
 * (locale, toast, live profile list, create trigger). Editions
 * keep only what is truly theirs: auth gating, routing, and
 * edition-specific pages; they compose this component with their
 * nav and pass their page content as children (or keep-alive
 * `pages`).
 */
import { AppShell, type ShellNavItem, type ShellNavGroup } from "./app-shell";
import type { BrowserAdapter, BrowserProfile } from "./adapter";
import { clearBrowserListCache } from "./browser-list";
import { CommandPalette } from "./command-palette";
import { CreateBrowserDialog } from "./create-browser-dialog";
import { messages, type Locale } from "./i18n/index";
import { openRemoteWindow } from "./remote-window";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useToast, type ToastFn } from "./toast";

export interface ConsoleAppUser {
  name: string;
  detail?: string;
}

export interface ConsoleAppContextValue {
  t: ReturnType<typeof messages>;
  locale: Locale;
  toast: ToastFn;
  adapter: BrowserAdapter;
  profiles: BrowserProfile[];
  onProfilesChange: (next: BrowserProfile[]) => void;
  reloadKey: number;
  bumpReload: () => void;
  openCreate: () => void;
  /** Open the create dialog with a library proxy preselected. */
  openCreateWithProxy: (proxyId: string) => void;
  /** True when the current identity may mutate (operator and above). */
  canOperate: boolean;
  /** Host routing helpers shared by shell widgets (activity center). */
  onOpenBrowser: (profile: BrowserProfile) => void;
  onNavigate: (key: string) => void;
}

const ConsoleAppContext = createContext<ConsoleAppContextValue | null>(null);

/** Host pages read the console context (null outside ConsoleApp). */
export function useConsoleApp(): ConsoleAppContextValue {
  const value = useContext(ConsoleAppContext);
  if (!value) throw new Error("useConsoleApp outside ConsoleApp");
  return value;
}

/** Context reader for optional shell widgets rendered outside ConsoleApp. */
export function useOptionalConsoleApp(): ConsoleAppContextValue | null {
  return useContext(ConsoleAppContext);
}

export interface ConsoleAppProps {
  adapter: BrowserAdapter;
  brand: ReactNode;
  user: ConsoleAppUser;
  /** Controls mutating palette actions and the create entry. */
  canOperate: boolean;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  theme: "dark" | "light";
  onThemeChange: (theme: "dark" | "light") => void;
  /** Optional tri-state theme control in the account popover. */
  themeMode?: import("./app-shell").ShellThemeMode;
  onThemeModeChange?: (mode: import("./app-shell").ShellThemeMode) => void;
  /** Sidebar nav: pass `groups` (preferred) or flat `nav`. */
  nav?: ShellNavItem[];
  navGroups?: ShellNavGroup[];
  activeKey: string;
  onNavigate: (key: string) => void;
  /** The browser detail currently open, for palette state. */
  currentBrowserId?: string | null;
  /** Host routing: open a browser's detail page. */
  onOpenBrowser: (profile: BrowserProfile) => void;
  onSignOut: () => void;
  banner?: ReactNode;
  sidebarExtra?: ReactNode;
  /** Forwarded to AppShell: pinned block above the account menu. */
  sidebarAccountSlot?: ReactNode;
  sidebarFooter?: ReactNode;
  accountSummary?: ReactNode;
  userMenuItems?: import("./app-shell").ShellUserMenuItem[];
  navigating?: boolean;
  focus?: boolean;
  /** Keep-alive pages (SPA hosts); inactive stay mounted, hidden. */
  pages?: { key: string; node: ReactNode }[];
  children?: ReactNode;
}

export function ConsoleApp({
  adapter,
  brand,
  user,
  canOperate,
  locale,
  onLocaleChange,
  theme,
  onThemeChange,
  themeMode,
  onThemeModeChange,
  nav,
  navGroups,
  activeKey,
  onNavigate,
  currentBrowserId = null,
  onOpenBrowser,
  onSignOut,
  banner,
  sidebarExtra,
  sidebarAccountSlot,
  sidebarFooter,
  accountSummary,
  userMenuItems,
  navigating,
  focus,
  pages,
  children,
}: ConsoleAppProps) {
  const t = messages(locale);
  const { toast } = useToast();
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [creating, setCreating] = useState(false);
  const [createProxyId, setCreateProxyId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const bumpReload = useMemo(() => () => setReloadKey((n) => n + 1), []);
  const onProfilesChange = useMemo(
    () => (next: BrowserProfile[]) => setProfiles(next),
    [],
  );
  const openCreate = useMemo(
    () => () => {
      setCreateProxyId(null);
      setCreating(true);
    },
    [],
  );
  const openCreateWithProxy = useMemo(
    () => (proxyId: string) => {
      setCreateProxyId(proxyId);
      setCreating(true);
    },
    [],
  );

  const context = useMemo<ConsoleAppContextValue>(
    () => ({
      t,
      locale,
      toast,
      adapter,
      profiles,
      onProfilesChange,
      reloadKey,
      bumpReload,
      openCreate,
      openCreateWithProxy,
      canOperate,
      onOpenBrowser,
      onNavigate,
    }),
    [t, locale, toast, adapter, profiles, onProfilesChange, reloadKey, bumpReload, openCreate, openCreateWithProxy, canOperate, onOpenBrowser, onNavigate],
  );

  const flatNav: ShellNavItem[] = navGroups
    ? navGroups.flatMap((group) => group.items)
    : (nav ?? []);

  const paletteAction = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      bumpReload();
    } catch (error) {
      // The shared palette surfaces plain messages; hosts with
      // richer error copy map them in their own wrappers.
      toast(error instanceof Error && error.message ? error.message : String(error), "error");
    }
  };

  const signOut = () => {
    // Drop the shared list cache + shell state so the next
    // account never flashes this account's browsers.
    clearBrowserListCache(adapter);
    setProfiles([]);
    onSignOut();
  };

  // The provider must wrap AppShell itself, not just `children`:
  // in keep-alive `pages` mode AppShell renders the page nodes and
  // never renders `children`, so a children-only provider never
  // mounts and every page calling useConsoleApp throws.
  return (
    <ConsoleAppContext.Provider value={context}>
      <AppShell
        brand={brand}
        groups={navGroups}
        nav={navGroups ? undefined : nav}
        activeKey={activeKey}
        onNavigate={onNavigate}
        user={user}
        locale={locale}
        onLocaleChange={onLocaleChange}
        theme={theme}
        onThemeChange={onThemeChange}
        themeMode={themeMode}
        onThemeModeChange={onThemeModeChange}
        onSignOut={signOut}
        userMenuItems={userMenuItems}
        sidebarExtra={sidebarExtra}
        sidebarAccountSlot={sidebarAccountSlot}
        accountSummary={accountSummary ?? sidebarFooter}
        banner={banner}
        navigating={navigating}
        focus={focus}
        pages={pages}
      >
        {children}
      </AppShell>
      <CommandPalette
        locale={locale}
        nav={flatNav}
        browsers={profiles}
        currentId={currentBrowserId}
        canOperate={canOperate}
        actions={{
          onNavigate,
          onCreate: openCreate,
          onOpenBrowser,
          onStart: (profile) =>
            void paletteAction(() => adapter.start(profile.id)),
          onStop: (profile) =>
            void paletteAction(() => adapter.stop(profile.id)),
          onWatch: (profile) =>
            void paletteAction(() => openRemoteWindow(adapter, profile.id, "watch")),
          onTakeover: (profile) =>
            void paletteAction(() => openRemoteWindow(adapter, profile.id, "control")),
        }}
      />
      <CreateBrowserDialog
        adapter={adapter}
        locale={locale}
        open={creating}
        toast={toast}
        initialProxyId={createProxyId}
        onClose={() => setCreating(false)}
        onCreated={bumpReload}
      />
    </ConsoleAppContext.Provider>
  );
}
