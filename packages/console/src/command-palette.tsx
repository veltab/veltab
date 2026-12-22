/**
 * ⌘K / Ctrl+K command palette (@veltab/console): jump to a page,
 * create a browser, or start/stop/watch/take over a browser.
 * Actions are injected by the host; browsers come from the host's
 * current list (selected/current first).
 */
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@veltab/ui/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@veltab/ui/components/ui/dialog";
import {
  Eye,
  Hand,
  Play,
  Plus,
  Square,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { BrowserProfile } from "./adapter";
import { messages, type Locale } from "./i18n/index";
import type { ShellNavItem } from "./app-shell";

export interface CommandPaletteActions {
  onNavigate: (key: string) => void;
  onCreate?: () => void;
  onOpenBrowser: (profile: BrowserProfile) => void;
  onStart?: (profile: BrowserProfile) => void;
  onStop?: (profile: BrowserProfile) => void;
  onWatch?: (profile: BrowserProfile) => void;
  onTakeover?: (profile: BrowserProfile) => void;
}

export function CommandPalette({
  locale,
  nav,
  browsers,
  currentId,
  canOperate = true,
  actions,
  open: openProp,
  onOpenChange,
}: {
  locale: Locale;
  nav: ShellNavItem[];
  browsers: BrowserProfile[];
  /** Currently open/selected browser, listed first. */
  currentId?: string | null;
  canOperate?: boolean;
  actions: CommandPaletteActions;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const t = messages(locale);
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen(!open);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const ordered = [...browsers].sort((a, b) =>
    a.id === currentId ? -1 : b.id === currentId ? 1 : 0,
  );
  const run = (fn?: () => void) => () => {
    setOpen(false);
    fn?.();
  };
  const browserActions = (
    profile: BrowserProfile,
  ): { key: string; label: string; icon: LucideIcon; fn?: () => void }[] =>
    profile.state === "running"
      ? [
          {
            key: "watch",
            label: t.watch,
            icon: Eye,
            fn: actions.onWatch && (() => actions.onWatch!(profile)),
          },
          ...(canOperate
            ? [
                {
                  key: "takeover",
                  label: t.takeover,
                  icon: Hand,
                  fn:
                    actions.onTakeover &&
                    (() => actions.onTakeover!(profile)),
                },
                {
                  key: "stop",
                  label: t.stop,
                  icon: Square,
                  fn: actions.onStop && (() => actions.onStop!(profile)),
                },
              ]
            : []),
        ]
      : canOperate
        ? [
            {
              key: "start",
              label: t.start,
              icon: Play,
              fn: actions.onStart && (() => actions.onStart!(profile)),
            },
          ]
        : [];

  /* Composed from Dialog directly instead of CommandDialog: the
     generated CommandDialog renders its sr-only title OUTSIDE the
     dialog portal, which leaks a stray heading into every page's
     heading structure. Here the header lives inside the content,
     where Radix can associate it. */
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="top-1/3 translate-y-0 overflow-hidden rounded-xl! p-0">
        <DialogHeader className="sr-only">
          <DialogTitle>{t.commandPaletteTitle}</DialogTitle>
        </DialogHeader>
        <Command>
      <CommandInput placeholder={t.commandPlaceholder} />
      <CommandList>
        <CommandEmpty>{t.noMatch}</CommandEmpty>
        <CommandGroup heading={t.commandPages}>
          {nav.map((item) => (
            <CommandItem
              key={item.key}
              value={`${item.label} ${item.key}`}
              onSelect={run(() => actions.onNavigate(item.key))}
            >
              <item.icon />
              {item.label}
            </CommandItem>
          ))}
          {canOperate && actions.onCreate && (
            <CommandItem
              value={`${t.newBrowser} create`}
              onSelect={run(actions.onCreate)}
            >
              <Plus />
              {t.newBrowser}
            </CommandItem>
          )}
        </CommandGroup>
        {ordered.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading={t.commandBrowsers}>
              {ordered.map((profile) => (
                <CommandItem
                  key={profile.id}
                  value={`${profile.displayName} ${profile.id} ${profile.tags.join(" ")} ${profile.timezone}`}
                  onSelect={run(() => actions.onOpenBrowser(profile))}
                >
                  <span
                    aria-hidden
                    className={
                      profile.state === "running"
                        ? "size-1.5 rounded-full bg-[var(--vt-status-running)]"
                        : "size-1.5 rounded-full bg-muted-foreground/50"
                    }
                  />
                  <span className="min-w-0 flex-1 truncate font-mono">
                    {profile.displayName}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {profile.state === "running" ? t.running : t.stopped}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        {ordered.some((profile) => browserActions(profile).length > 0) && (
          <>
            <CommandSeparator />
            <CommandGroup heading={t.commandActions}>
              {ordered.flatMap((profile) =>
                browserActions(profile)
                  .filter((action) => action.fn)
                  .map((action) => (
                    <CommandItem
                      key={`${profile.id}-${action.key}`}
                      value={`${action.label} ${profile.displayName} ${profile.id}`}
                      onSelect={run(action.fn)}
                    >
                      <action.icon />
                      <span>
                        {action.label} ·{" "}
                        <span className="font-mono">
                          {profile.displayName}
                        </span>
                      </span>
                    </CommandItem>
                  )),
              )}
            </CommandGroup>
          </>
        )}
      </CommandList>
      </Command>
      </DialogContent>
    </Dialog>
  );
}
