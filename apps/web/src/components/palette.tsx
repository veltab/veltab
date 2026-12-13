import { browserAdapter } from "@/lib/adapter";
import type { BrowserProfile } from "@veltab/console/adapter";
import type { ShellNavItem } from "@veltab/console/app-shell";
import { CommandPalette } from "@veltab/console/command-palette";
import { messages, type Locale } from "@veltab/console/i18n";
import type { ToastFn } from "@veltab/console/toast";

/** Global command palette wired to the host's navigation/actions. */
export function Palette({
  locale,
  nav,
  browsers,
  currentId,
  canOperate,
  toast,
  onNavigate,
  onCreate,
  onOpenBrowser,
  onMutated,
}: {
  locale: Locale;
  nav: ShellNavItem[];
  browsers: BrowserProfile[];
  currentId: string | null;
  canOperate: boolean;
  toast: ToastFn;
  onNavigate: (key: string) => void;
  onCreate?: () => void;
  onOpenBrowser: (profile: BrowserProfile) => void;
  onMutated: () => void;
}) {
  const t = messages(locale);
  const action = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      onMutated();
    } catch (err) {
      toast(err instanceof Error ? err.message : t.actionFailed, "error");
    }
  };
  return (
    <CommandPalette
      locale={locale}
      nav={nav}
      browsers={browsers}
      currentId={currentId}
      canOperate={canOperate}
      actions={{
        onNavigate,
        onCreate,
        onOpenBrowser,
        onStart: (profile) =>
          void action(() => browserAdapter.start(profile.id)),
        onStop: (profile) =>
          void action(() => browserAdapter.stop(profile.id)),
        onWatch: (profile) =>
          void action(async () => {
            const { url } = await browserAdapter.remoteUrl(profile.id, "watch");
            window.open(url, "_blank");
          }),
        onTakeover: (profile) =>
          void action(async () => {
            const { url } = await browserAdapter.remoteUrl(
              profile.id,
              "control",
            );
            window.open(url, "_blank");
          }),
      }}
    />
  );
}
