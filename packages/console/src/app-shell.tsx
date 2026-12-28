/**
 * Shared console shell (@veltab/console): Stitch Veltab Cloud Console
 * sidebar with brand, injected nav (with counts / plan badge), and an
 * account popover (plan summary, theme mode, 8-language switch, sign
 * out, plus injected items). Mobile top bar with sidebar drawer.
 * Page keep-alive is host-controlled: pass `pages` with only the
 * visited pages and inactive ones stay mounted but hidden; or pass
 * `children` and control mounting entirely.
 */
import { Avatar, AvatarFallback } from "@veltab/ui/components/ui/avatar";
import { Button } from "@veltab/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@veltab/ui/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@veltab/ui/components/ui/sidebar";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import { TooltipProvider } from "@veltab/ui/components/ui/tooltip";
import { cn } from "@veltab/ui/lib/utils";
import {
  Check,
  ChevronsUpDown,
  Globe,
  LogOut,
  Monitor,
  Moon,
  Sun,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { LOCALE_OPTIONS, messages, type Locale } from "./i18n/index";

export type ShellThemeMode = "auto" | "light" | "dark";

export interface ShellNavItem {
  key: string;
  label: string;
  icon: LucideIcon;
  badge?: string;
  /** Counts are plain muted numerals; brand is the indigo plan pill. */
  badgeTone?: "muted" | "brand";
}

/** A labelled sidebar section; omit `label` for an unheaded group. */
export interface ShellNavGroup {
  label?: string;
  items: ShellNavItem[];
}

export interface ShellUserMenuItem {
  key: string;
  label: string;
  icon?: LucideIcon;
  destructive?: boolean;
  onSelect: () => void;
}

export interface AppShellProps {
  /** Brand block (logo + wordmark + optional edition badge). */
  brand: ReactNode;
  /** Flat nav (legacy). Ignored when `groups` is provided. */
  nav?: ShellNavItem[];
  /**
   * Grouped nav: rendered as SidebarGroup sections in order.
   * When provided it takes precedence over `nav`.
   */
  groups?: ShellNavGroup[];
  activeKey: string;
  onNavigate: (key: string) => void;
  user: { name: string; detail?: string; initials?: string };
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  theme: "dark" | "light";
  onThemeChange: (theme: "dark" | "light") => void;
  /** Optional tri-state theme control (Auto / Light / Dark). */
  themeMode?: ShellThemeMode;
  onThemeModeChange?: (mode: ShellThemeMode) => void;
  onSignOut: () => void;
  /** Extra user-menu items, rendered above theme/language. */
  userMenuItems?: ShellUserMenuItem[];
  /** Plan/usage summary rendered inside the account popover. */
  accountSummary?: ReactNode;
  /**
   * Pinned block at the bottom of the sidebar, directly above
   * the account menu — always visible, unlike accountSummary,
   * which only surfaces inside the popover. Hosts render
   * glanceable account state here (e.g. the Cloud low-balance
   * line: remaining hours + a link to Usage, shown only while
   * the balance is low).
   */
  sidebarAccountSlot?: ReactNode;
  /** Extra sidebar block under the nav (e.g. backup actions). */
  sidebarExtra?: ReactNode;
  /** Banner above the page content (announcement, verify email…). */
  banner?: ReactNode;
  /**
   * Route/data loading in flight: shows a 2px top progress bar.
   * The bar fades in after a short delay, so fast switches
   * never flash it.
   */
  navigating?: boolean;
  /** Keep-alive pages; inactive stay mounted, hidden. */
  pages?: { key: string; node: ReactNode }[];
  children?: ReactNode;
  /** Focus mode: hide sidebar, mobile bar and banner; full-viewport main. */
  focus?: boolean;
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (
    parts
      .slice(0, 2)
      .map((part) => part[0]!.toUpperCase())
      .join("") || "VT"
  );
}

export function AppShell({
  brand,
  nav,
  groups,
  activeKey,
  onNavigate,
  user,
  locale,
  onLocaleChange,
  theme,
  onThemeChange,
  themeMode,
  onThemeModeChange,
  onSignOut,
  userMenuItems,
  accountSummary,
  sidebarAccountSlot,
  sidebarExtra,
  banner,
  navigating,
  pages,
  children,
  focus,
}: AppShellProps) {
  const t = messages(locale);
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const initials = user.initials ?? initialsOf(user.name);

  // Page-switch transition: fade + 4px rise on the incoming page
  // via WAAPI, so keep-alive pages are never remounted. Skips the
  // first paint and honors prefers-reduced-motion.
  const pageRefs = useRef(new Map<string, HTMLDivElement>());
  const contentRef = useRef<HTMLDivElement>(null);
  const firstPage = useRef(true);
  useEffect(() => {
    if (firstPage.current) {
      firstPage.current = false;
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    const el = pages ? pageRefs.current.get(activeKey) : contentRef.current;
    el?.animate(
      [
        { opacity: 0, transform: "translateY(4px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
    // pages identity changes per render in hosts; key on activeKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  const avatar = (
    <Avatar className="size-8 rounded-lg after:rounded-lg">
      <AvatarFallback className="rounded-lg bg-brand-muted text-xs font-semibold tracking-wide text-brand-muted-foreground">
        {initials}
      </AvatarFallback>
    </Avatar>
  );

  const themeOptions: ReadonlyArray<{
    value: ShellThemeMode;
    label: string;
    icon: LucideIcon;
  }> = [
    { value: "auto", label: t.themeAuto, icon: Monitor },
    { value: "light", label: t.themeLight, icon: Sun },
    { value: "dark", label: t.themeDark, icon: Moon },
  ];
  const currentLocaleLabel =
    LOCALE_OPTIONS.find((opt) => opt.code === locale)?.label ?? locale;

  // The sidebar and the mobile top bar each render an instance of
  // this menu; each instance owns its open state. Sharing one state
  // opened both instances at once (two stacked panels) because both
  // contents render in portals, even when one trigger is hidden.
  const userMenu = (
    trigger: ReactNode,
    open: boolean,
    onOpenChange: (open: boolean) => void,
  ) => (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        collisionPadding={8}
        className="max-h-[min(34rem,calc(100vh-1rem))] w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg p-0"
      >
        <div className="flex items-center gap-2.5 px-3 py-3">
          {avatar}
          <div className="grid min-w-0 flex-1 leading-tight">
            <p className="truncate text-[13px] font-medium">{user.name}</p>
            {user.detail && (
              <p className="truncate text-[11px] text-muted-foreground">
                {user.detail}
              </p>
            )}
          </div>
        </div>

        {accountSummary && (
          <>
            <DropdownMenuSeparator />
            <div className="p-2.5">{accountSummary}</div>
          </>
        )}

        {userMenuItems && userMenuItems.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <div className="p-1">
              {userMenuItems.map((item) => (
                <DropdownMenuItem
                  key={item.key}
                  variant={item.destructive ? "destructive" : "default"}
                  onClick={() => {
                    item.onSelect();
                    onOpenChange(false);
                  }}
                >
                  {item.icon && <item.icon />} {item.label}
                </DropdownMenuItem>
              ))}
            </div>
          </>
        )}

        <DropdownMenuSeparator />
        {themeMode && onThemeModeChange ? (
          <div className="p-1">
            <div className="flex items-center gap-1.5 px-1.5 py-1">
              <span className="text-sm">{t.theme}</span>
              <div
                role="group"
                aria-label={t.theme}
                className="ml-auto flex gap-0.5 rounded-md border border-border bg-muted p-0.5"
              >
                {themeOptions.map(({ value, label, icon: Icon }) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={label}
                    title={label}
                    aria-pressed={themeMode === value}
                    className={cn(
                      "h-6 rounded-sm px-1.5",
                      themeMode === value
                        ? "bg-popover text-foreground shadow-sm hover:bg-popover"
                        : "text-muted-foreground",
                    )}
                    onClick={() => onThemeModeChange(value)}
                  >
                    <Icon />
                  </Button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="px-3 pt-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
              {t.theme}
            </div>
            <div className="p-1">
              <DropdownMenuItem
                onClick={() => onThemeChange(theme === "dark" ? "light" : "dark")}
              >
                {theme === "dark" ? <Sun /> : <Moon />} {t.theme}
              </DropdownMenuItem>
            </div>
          </>
        )}

        <div className="p-1">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Globe /> {t.switchLanguageLabel}
              <span className="ml-auto pr-1 text-xs text-muted-foreground">
                {currentLocaleLabel}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-36">
              {LOCALE_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.code}
                  onClick={() => onLocaleChange(opt.code)}
                >
                  {opt.label}
                  {opt.code === locale && (
                    <Check className="ml-auto text-brand" />
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </div>

        <DropdownMenuSeparator />
        <div className="p-1">
          <DropdownMenuItem variant="destructive" onClick={onSignOut}>
            <LogOut /> {t.signOut}
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <TooltipProvider>
      <SidebarProvider
        style={{ "--sidebar-width": "14rem" } as CSSProperties}
        className="bg-transparent"
      >
        {navigating && (
          <div
            role="progressbar"
            aria-label={t.loading}
            className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden"
          >
            <div className="vt-nav-progress h-full w-1/3 rounded-r-full bg-primary" />
          </div>
        )}
        {!focus && (
          <Sidebar collapsible="icon" variant="floating">
            <SidebarHeader className="px-4 pt-5 pb-2">
              <div className="flex min-h-9 items-center gap-2 px-0 text-foreground group-data-[collapsible=icon]:justify-center">
                {brand}
              </div>
            </SidebarHeader>
            <SidebarContent>
              {(groups ?? [{ items: nav ?? [] }]).map((group, gi) => (
                <SidebarGroup
                  key={group.label ?? `group-${gi}`}
                  className="py-2"
                >
                  {group.label && (
                    <SidebarGroupLabel className="h-6 px-2 text-[11px] font-medium tracking-normal">
                      {group.label}
                    </SidebarGroupLabel>
                  )}
                  <SidebarGroupContent>
                    <SidebarMenu className="gap-1">
                      {group.items.map((item) => (
                        <SidebarMenuItem key={item.key}>
                          <SidebarMenuButton
                            tooltip={item.label}
                            isActive={activeKey === item.key}
                            aria-current={
                              activeKey === item.key ? "page" : undefined
                            }
                            onClick={() => onNavigate(item.key)}
                            className="h-9 gap-2.5 rounded-md px-2 text-[13px] data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground [&_svg]:size-4 [&_svg]:text-muted-foreground data-active:[&_svg]:text-foreground"
                          >
                            <item.icon />
                            <span>{item.label}</span>
                          </SidebarMenuButton>
                          {item.badge && (
                            <SidebarMenuBadge
                              className={cn(
                                "font-mono text-[11px] tabular-nums",
                                item.badgeTone === "brand"
                                  ? "h-4 rounded-sm bg-brand-muted px-1.5 font-sans text-[10px] font-medium text-brand-muted-foreground"
                                  : "bg-transparent px-2 font-normal text-muted-foreground",
                              )}
                            >
                              {item.badge}
                            </SidebarMenuBadge>
                          )}
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              ))}
              {sidebarExtra && <div className="mt-auto">{sidebarExtra}</div>}
            </SidebarContent>
            <SidebarFooter className="border-t border-sidebar-border p-2">
              {sidebarAccountSlot}
              {userMenu(
                <SidebarMenuButton
                  size="lg"
                  tooltip={user.name}
                  className="h-12 gap-2.5 rounded-lg px-2 data-[state=open]:bg-sidebar-accent data-[state=open]:text-foreground"
                >
                  {avatar}
                  <span className="grid min-w-0 flex-1 text-left leading-tight">
                    <span className="truncate text-[13px] font-medium text-foreground">
                      {user.name}
                    </span>
                    {user.detail && (
                      <span className="truncate text-[11px] text-muted-foreground">
                        {user.detail}
                      </span>
                    )}
                  </span>
                  <ChevronsUpDown className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
                </SidebarMenuButton>,
                menuOpen,
                setMenuOpen,
              )}
            </SidebarFooter>
          </Sidebar>
        )}

        <SidebarInset
          className={cn("min-w-0 bg-transparent", !focus && "vt-stage")}
        >
          {/* Mobile top bar */}
          {!focus && (
            <header className="sticky top-0 z-30 flex h-14 items-center gap-1.5 border-b border-border bg-background/85 px-3 backdrop-blur md:hidden">
              <SidebarTrigger
                aria-label={t.menu}
                className="text-muted-foreground"
              />
              <div className="flex min-w-0 items-center gap-2 px-1 text-foreground">
                {brand}
              </div>
              <span className="flex-1" />
              {userMenu(
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={user.name}
                >
                  {avatar}
                </Button>,
                mobileMenuOpen,
                setMobileMenuOpen,
              )}
            </header>
          )}

          <main
            aria-busy={navigating || undefined}
            className={
              focus
                ? "flex h-svh flex-col overflow-hidden p-0 max-w-none"
                : "mx-auto w-full max-w-[1440px] flex-1 px-4 pt-0 pb-10 sm:px-6"
            }
          >
            {!focus && banner}
            {pages ? (
              pages.map((page) => (
                <div
                  key={page.key}
                  ref={(el) => {
                    if (el) pageRefs.current.set(page.key, el);
                    else pageRefs.current.delete(page.key);
                  }}
                  className={cn(
                    page.key === activeKey
                      ? focus
                        ? "flex min-h-0 flex-1 flex-col"
                        : undefined
                      : "hidden",
                  )}
                >
                  {page.node}
                </div>
              ))
            ) : (
              <div
                ref={contentRef}
                className={
                  focus ? "flex min-h-0 flex-1 flex-col" : undefined
                }
              >
                {children}
              </div>
            )}
          </main>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}

/**
 * First-paint placeholder shaped like the real shell + list page
 * (14rem sidebar, account footer, PageHeader, toolbar, card grid), so
 * content landing does not shift layout. Hosts render this while
 * session/data load, then swap in AppShell.
 */
export function ShellSkeleton({
  navItems = 5,
  cards = 6,
}: {
  navItems?: number;
  cards?: number;
}) {
  return (
    <div aria-hidden className="flex min-h-svh w-full bg-background">
      <aside className="hidden w-56 shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:flex">
        <div className="px-4 pt-4 pb-1">
          <Skeleton className="h-9 w-32 rounded-md" />
        </div>
        <div className="flex flex-col gap-0.5 px-2 py-1.5">
          {Array.from({ length: navItems }, (_, i) => (
            <Skeleton
              key={i}
              className={cn("h-8 rounded-md", i % 3 === 2 && "w-4/5")}
            />
          ))}
        </div>
        <div className="mt-auto border-t border-sidebar-border p-2">
          <div className="flex h-12 items-center gap-2.5 px-2">
            <Skeleton className="size-8 shrink-0 rounded-lg" />
            <div className="grid flex-1 gap-1.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3 w-16" />
            </div>
          </div>
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        <div className="flex h-14 items-center gap-2 border-b border-border px-3 md:hidden">
          <Skeleton className="size-8 rounded-md" />
          <Skeleton className="h-6 w-24 rounded-md" />
          <span className="flex-1" />
          <Skeleton className="size-8 rounded-lg" />
        </div>
        <main className="w-full px-4 pb-10 sm:px-6">
          <div className="mb-4 flex flex-wrap items-center gap-3 border-b border-border py-4">
            <Skeleton className="h-7 w-24 rounded-md" />
            <Skeleton className="h-8 w-48 rounded-lg" />
            <span className="flex-1" />
            <Skeleton className="h-8 w-52 rounded-md" />
            <Skeleton className="h-8 w-28 rounded-md" />
          </div>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
            <div className="flex gap-2">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="h-7 w-16 rounded-full" />
              ))}
            </div>
            <Skeleton className="h-7 w-64 rounded-md" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: cards }, (_, i) => (
              <Skeleton key={i} className="h-72 w-full rounded-lg bg-card" />
            ))}
          </div>
        </main>
      </div>
    </div>
  );
}
