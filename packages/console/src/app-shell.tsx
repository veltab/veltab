/**
 * Shared console shell (@veltab/console): shadcn sidebar with brand,
 * injected nav, user menu (8-language switch, theme, sign out, plus
 * injected items), mobile top bar + bottom tab bar. Page keep-alive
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
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@veltab/ui/components/ui/sidebar";
import { TooltipProvider } from "@veltab/ui/components/ui/tooltip";
import { cn } from "@veltab/ui/lib/utils";
import {
  Check,
  ChevronsUpDown,
  Globe,
  LogOut,
  Moon,
  Sun,
  type LucideIcon,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { LOCALE_OPTIONS, messages, type Locale } from "./i18n/index";

export interface ShellNavItem {
  key: string;
  label: string;
  icon: LucideIcon;
  badge?: string;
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
  nav: ShellNavItem[];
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
  /** Keep-alive pages; inactive stay mounted, hidden. */
  pages?: { key: string; node: ReactNode }[];
  children?: ReactNode;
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
  pages,
  children,
}: AppShellProps) {
  const t = messages(locale);
  const initials = user.initials ?? initialsOf(user.name);

  const userMenu = (trigger: ReactNode) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="w-60">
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
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Globe /> {t.switchLanguageLabel}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-40">
            {LOCALE_OPTIONS.map((opt) => (
              <DropdownMenuItem
                key={opt.code}
                onClick={() => onLocaleChange(opt.code)}
                className="justify-between"
              >
                <span>{opt.label}</span>
                {opt.code === locale && <Check />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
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
      <Sidebar collapsible="icon">
        <SidebarHeader className="px-3 pt-4 pb-2">
          <div className="flex items-center gap-2.5 px-1 group-data-[collapsible=icon]:justify-center">
            {brand}
          </div>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {nav.map((item) => (
                  <SidebarMenuItem key={item.key}>
                    <SidebarMenuButton
                      tooltip={item.label}
                      isActive={activeKey === item.key}
                      aria-current={activeKey === item.key ? "page" : undefined}
                      onClick={() => onNavigate(item.key)}
                    >
                      <item.icon />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                    {item.badge && (
                      <SidebarMenuBadge>{item.badge}</SidebarMenuBadge>
                    )}
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
          {sidebarExtra}
        </SidebarContent>
        <SidebarFooter className="border-t border-sidebar-border">
          {userMenu(
            <SidebarMenuButton
              size="lg"
              tooltip={user.name}
              className="data-[state=open]:bg-sidebar-accent"
            >
              <Avatar className="size-8 rounded-lg">
                <AvatarFallback className="rounded-lg bg-primary/15 text-xs font-semibold text-primary">
                  {initials}
                </AvatarFallback>
              </Avatar>
              <span className="grid min-w-0 flex-1 text-left leading-tight">
                <span className="truncate text-sm font-medium">
                  {user.name}
                </span>
                {user.detail && (
                  <span className="truncate text-xs text-muted-foreground">
                    {user.detail}
                  </span>
                )}
              </span>
              <ChevronsUpDown className="ml-auto size-4 shrink-0 text-muted-foreground" />
            </SidebarMenuButton>,
          )}
        </SidebarFooter>
      </Sidebar>

      <SidebarInset className="min-w-0 bg-background">
        {/* Mobile top bar */}
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-background/85 px-4 backdrop-blur md:hidden">
          <SidebarTrigger aria-label={t.menu} />
          <div className="flex min-w-0 items-center gap-2">{brand}</div>
          <span className="flex-1" />
          {userMenu(
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={user.name}
              className="rounded-lg"
            >
              <Avatar className="size-8 rounded-lg">
                <AvatarFallback className="rounded-lg bg-primary/15 text-xs font-semibold text-primary">
                  {initials}
                </AvatarFallback>
              </Avatar>
            </Button>,
          )}
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-5 pb-24 sm:px-6 md:pb-10">
          {banner}
          {pages
            ? pages.map((page) => (
                <div
                  key={page.key}
                  className={cn(page.key === activeKey ? undefined : "hidden")}
                >
                  {page.node}
                </div>
              ))
            : children}
        </main>

        {/* Mobile bottom tab bar */}
        <nav
          aria-label={t.browsers}
          className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-background/92 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
        >
          {nav.map((item) => (
            <Button
              key={item.key}
              type="button"
              variant="ghost"
              aria-current={activeKey === item.key ? "page" : undefined}
              onClick={() => onNavigate(item.key)}
              className={cn(
                "min-h-14 flex-1 flex-col gap-0.5 rounded-none px-1 text-[11px]",
                activeKey === item.key
                  ? "font-medium text-primary hover:text-primary"
                  : "text-muted-foreground",
              )}
            >
              <item.icon className="size-5" />
              <span className="max-w-full truncate">{item.label}</span>
            </Button>
          ))}
        </nav>
      </SidebarInset>
    </SidebarProvider>
    </TooltipProvider>
  );
}
