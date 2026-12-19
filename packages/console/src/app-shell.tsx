/**
 * Shared console shell (@veltab/console): shadcn sidebar with brand,
 * injected nav, user menu (8-language switch, theme, sign out, plus
 * injected items), mobile top bar with sidebar drawer. Page keep-alive
 * is host-controlled: pass `pages` with only the visited pages and
 * inactive ones stay mounted but hidden; or pass `children` and
 * control mounting entirely.
 */
import { Avatar, AvatarFallback } from "@veltab/ui/components/ui/avatar";
import { Button } from "@veltab/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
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
  ChevronDown,
  ChevronsUpDown,
  Globe,
  LogOut,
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

export interface ShellNavItem {
  key: string;
  label: string;
  icon: LucideIcon;
  badge?: string;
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
  onSignOut: () => void;
  /** Extra user-menu items, rendered above language/theme. */
  userMenuItems?: ShellUserMenuItem[];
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
  onSignOut,
  userMenuItems,
  sidebarExtra,
  banner,
  navigating,
  pages,
  children,
  focus,
}: AppShellProps) {
  const t = messages(locale);
  const [langOpen, setLangOpen] = useState(false);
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
      { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
    // pages identity changes per render in hosts; key on activeKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  const avatar = (
    <Avatar className="size-8 rounded-lg after:rounded-lg">
      <AvatarFallback className="rounded-lg bg-primary/12 text-xs font-semibold tracking-wide text-link">
        {initials}
      </AvatarFallback>
    </Avatar>
  );

  const userMenu = (trigger: ReactNode) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" collisionPadding={8} className="w-60 max-w-[calc(100vw-1rem)] rounded-xl">
        <div className="px-2 py-1.5">
          <p className="truncate text-sm font-medium">{user.name}</p>
          {user.detail && (
            <p className="truncate text-xs text-muted-foreground">
              {user.detail}
            </p>
          )}
        </div>
        <DropdownMenuSeparator />
        {userMenuItems?.map((item) => (
          <DropdownMenuItem
            key={item.key}
            variant={item.destructive ? "destructive" : "default"}
            onClick={item.onSelect}
          >
            {item.icon && <item.icon />} {item.label}
          </DropdownMenuItem>
        ))}
        {userMenuItems && userMenuItems.length > 0 && (
          <DropdownMenuSeparator />
        )}
        <DropdownMenuItem
          aria-expanded={langOpen}
          onSelect={(e) => {
            e.preventDefault();
            setLangOpen((v) => !v);
          }}
          className="justify-between"
        >
          <span className="flex items-center gap-2">
            <Globe /> {t.switchLanguageLabel}
          </span>
          <ChevronDown
            className={cn(
              "size-3.5 text-muted-foreground transition-transform",
              langOpen && "rotate-180",
            )}
          />
        </DropdownMenuItem>
        {langOpen && (
          <div className="max-h-56 overflow-y-auto py-0.5 pl-4">
            {LOCALE_OPTIONS.map((opt) => (
              <DropdownMenuItem
                key={opt.code}
                onClick={() => onLocaleChange(opt.code)}
                className="justify-between"
              >
                <span>{opt.label}</span>
                {opt.code === locale && <Check className="text-link" />}
              </DropdownMenuItem>
            ))}
          </div>
        )}
        <DropdownMenuItem
          onClick={() => onThemeChange(theme === "dark" ? "light" : "dark")}
        >
          {theme === "dark" ? <Sun /> : <Moon />} {t.theme}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onSignOut}>
          <LogOut /> {t.signOut}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <TooltipProvider>
    <SidebarProvider
      style={{ "--sidebar-width": "15rem" } as CSSProperties}
      className="bg-background"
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
      <Sidebar collapsible="icon">
        <SidebarHeader className="px-3 pt-5 pb-3">
          <div className="flex min-h-8 items-center gap-2.5 px-1 text-foreground group-data-[collapsible=icon]:justify-center">
            {brand}
          </div>
        </SidebarHeader>
        <SidebarContent>
          {(groups ?? [{ items: nav ?? [] }]).map((group, gi) => (
            <SidebarGroup key={group.label ?? `group-${gi}`} className="py-1">
              {group.label && (
                <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
              )}
              <SidebarGroupContent>
                <SidebarMenu className="gap-0.5">
                  {group.items.map((item) => (
                    <SidebarMenuItem key={item.key}>
                      <SidebarMenuButton
                        tooltip={item.label}
                        isActive={activeKey === item.key}
                        aria-current={activeKey === item.key ? "page" : undefined}
                        onClick={() => onNavigate(item.key)}
                        className="h-9 gap-2.5 text-sm data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground [&_svg]:text-muted-foreground data-active:[&_svg]:text-link"
                      >
                        <item.icon />
                        <span>{item.label}</span>
                      </SidebarMenuButton>
                      {item.badge && (
                        <SidebarMenuBadge className="rounded-full bg-primary/10 px-1.5 text-[11px] font-medium text-link">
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
        <SidebarFooter className="border-t border-sidebar-border p-2.5">
          {userMenu(
            <SidebarMenuButton
              size="lg"
              tooltip={user.name}
              className="gap-2.5 px-2 data-[state=open]:bg-sidebar-accent data-[state=open]:text-foreground"
            >
              {avatar}
              <span className="grid min-w-0 flex-1 text-left leading-tight">
                <span className="truncate text-sm font-medium text-foreground">
                  {user.name}
                </span>
                {user.detail && (
                  <span className="truncate text-xs text-muted-foreground">
                    {user.detail}
                  </span>
                )}
              </span>
              <ChevronsUpDown className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
            </SidebarMenuButton>,
          )}
        </SidebarFooter>
      </Sidebar>
      )}

      <SidebarInset className="min-w-0 bg-background">
        {/* Mobile top bar */}
        {!focus && (
        <header className="sticky top-0 z-30 flex h-14 items-center gap-1.5 border-b border-border bg-background/85 px-3 backdrop-blur md:hidden">
          <SidebarTrigger aria-label={t.menu} className="text-muted-foreground" />
          <div className="flex min-w-0 items-center gap-2 px-1 text-foreground">
            {brand}
          </div>
          <span className="flex-1" />
        </header>
        )}

        <main
          aria-busy={navigating || undefined}
          className={
            focus
              ? "flex h-svh flex-col overflow-hidden p-0 max-w-none"
              : "mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-10 sm:px-6"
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
              className={focus ? "flex min-h-0 flex-1 flex-col" : undefined}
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
 * (15rem sidebar, account footer, PageHeader, toolbar, card
 * grid), so content landing does not shift layout. Hosts render
 * this while session/data load, then swap in AppShell.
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
      <aside className="hidden w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:flex">
        <div className="px-3 pt-5 pb-3">
          <Skeleton className="mx-1 h-8 w-28 rounded-lg" />
        </div>
        <div className="flex flex-col gap-0.5 px-2 py-1">
          {Array.from({ length: navItems }, (_, i) => (
            <Skeleton
              key={i}
              className={cn("h-8 rounded-md", i % 3 === 2 && "w-4/5")}
            />
          ))}
        </div>
        <div className="mt-auto border-t border-sidebar-border p-2.5">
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
        <main className="mx-auto w-full max-w-6xl px-4 pt-6 pb-10 sm:px-6">
          <div className="mb-5 flex flex-wrap items-center gap-3">
            <div className="min-w-0">
              <Skeleton className="h-7 w-36 rounded-md" />
              <Skeleton className="mt-1.5 h-3.5 w-56" />
            </div>
            <span className="flex-1" />
            <Skeleton className="h-9 w-28 rounded-md" />
          </div>
          <div className="mb-4 flex items-center gap-2">
            <Skeleton className="h-9 w-full max-w-xs rounded-md" />
            <Skeleton className="hidden h-9 w-40 rounded-md sm:block" />
            <span className="flex-1" />
            <Skeleton className="hidden h-9 w-20 rounded-md sm:block" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: cards }, (_, i) => (
              <Skeleton
                key={i}
                className="h-64 w-full rounded-xl bg-card ring-1 ring-border"
              />
            ))}
          </div>
        </main>
      </div>
    </div>
  );
}
