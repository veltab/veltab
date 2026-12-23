/**
 * Dialogs used by the browser detail page (@veltab/console):
 * self-check details, secure store credentials, extensions and logs/disk.
 * Secure store / extensions / logs-disk keep the existing inner component
 * behavior (reveal-then-copy, upload/delete/clean/log fetch) and
 * are only hosted inside dialogs here.
 */
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@veltab/ui/components/ui/dialog";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import {
  Loader2,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BrowserAdapter,
  SelfcheckItem,
  VaultEntrySummary,
} from "./adapter";
import { apiErrorText } from "./api-error";
import { ConfirmDialog } from "./confirm-dialog";
import { messages, type Locale, type Messages } from "./i18n/index";
import type { ToastFn } from "./toast";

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
 * Fetch-then-copy action: the value is produced only at click
 * time and written straight to the clipboard — for passwords it
 * comes from the adapter's reveal call (audit-logged
 * server-side); the plaintext is never rendered and never held
 * in component state.
 */
function FetchCopyButton({
  t,
  label,
  onFetch,
}: {
  t: Messages;
  label?: string;
  onFetch: () => Promise<string>;
}) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    try {
      const value = await onFetch();
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Reveal or clipboard failures surface via the caller's toast.
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      type="button"
      variant="link"
      size="xs"
      className="h-auto shrink-0 px-0"
      disabled={busy}
      onClick={() => void copy()}
    >
      {copied ? t.copied : (label ?? t.copyPassword)}
    </Button>
  );
}

/**
 * Secure store entries linked to this browser (capability: vault).
 * Lists metadata only; the password moves solely through the
 * reveal-then-clipboard path above.
 */
export function VaultCredentials({
  adapter,
  profileId,
  t,
}: {
  adapter: BrowserAdapter;
  profileId: string;
  t: Messages;
}) {
  const [entries, setEntries] = useState<VaultEntrySummary[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    adapter
      .listVaultEntries?.(profileId)
      .then((rows) => {
        if (!cancelled) setEntries(rows);
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [adapter, profileId]);
  if (entries === null) return null;
  if (entries.length === 0) {
    return <p className="text-xs text-muted-foreground">{t.vaultNone}</p>;
  }
  return (
    <ul className="divide-y divide-border">
      {entries.map((entry) => {
        const permission =
          entry.agentPermission === "auto"
            ? t.vaultUseAutomatically
            : entry.agentPermission === "ask"
              ? t.vaultAskFirst
              : null;
        return (
          <li key={entry.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <p className="truncate text-sm font-medium">{entry.site}</p>
                {permission && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {permission}
                  </span>
                )}
              </div>
              <p className="truncate font-mono text-xs text-muted-foreground">
                {entry.username}
              </p>
            </div>
            <FetchCopyButton
              t={t}
              label={t.copyUsername}
              onFetch={() => Promise.resolve(entry.username)}
            />
            <FetchCopyButton
              t={t}
              onFetch={() => adapter.revealVaultPassword!(entry.id)}
            />
          </li>
        );
      })}
    </ul>
  );
}

export function ExtensionsCard({
  adapter,
  locale,
  id,
  canOperate,
  toast,
  onCountChange,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  id: string;
  canOperate: boolean;
  toast?: ToastFn;
  onCountChange?: (count: number) => void;
}) {
  const t = messages(locale);
  const [extensions, setExtensions] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    try {
      const list = await adapter.listExtensions(id);
      setExtensions(list);
      onCountChange?.(list.length);
      setError("");
    } catch (e) {
      setError(apiErrorText(e, t, t.loadFailed));
    }
  }, [adapter, id, t, onCountChange]);
  useEffect(() => {
    void load();
  }, [load]);
  const skeletonVisible = useDelayedVisible(extensions === null && !error);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
      setNotice(t.extensionRestartHint);
    } catch (e) {
      setError(apiErrorText(e, t, t.actionFailed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {canOperate && (
        <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                void act(async () => {
                  await adapter.installExtension(id, file);
                  toast?.(t.extInstalled, "success");
                });
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              <Upload /> {t.installExtension}
            </Button>
          </>
        </div>
      )}
      <div className="space-y-2">
        {error && <p className="text-[13px] text-destructive">{error}</p>}
        {notice && (
          <p className="text-[13px] text-muted-foreground">{notice}</p>
        )}
        {extensions === null && !error && (
          <Skeleton
            aria-hidden
            className={`h-9 w-full rounded-lg transition-opacity duration-200 motion-reduce:transition-none ${
              skeletonVisible ? "opacity-100" : "opacity-0"
            }`}
          />
        )}
        {extensions !== null && extensions.length === 0 && (
          <p className="text-[13px] text-muted-foreground">{t.noExtensions}</p>
        )}
        {(extensions ?? []).map((name) => (
          <div
            key={name}
            className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-1.5 transition-colors hover:bg-muted/40"
          >
            <span className="flex min-w-0 items-center gap-2 font-mono text-[13px]">
              <Puzzle className="size-3.5 shrink-0 text-link" />
              <span className="truncate">{name}</span>
            </span>
            {canOperate && (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={t.delete}
                disabled={busy}
                onClick={() => setConfirmDelete(name)}
              >
                <Trash2 />
              </Button>
            )}
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={confirmDelete !== null}
        title={t.confirmDeleteExtension(confirmDelete ?? "")}
        confirmLabel={t.delete}
        cancelLabel={t.cancel}
        busy={busy}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          const name = confirmDelete;
          if (!name) return;
          void act(() => adapter.removeExtension(id, name)).then(() =>
            setConfirmDelete(null),
          );
        }}
      />
    </div>
  );
}

export function LogsDiskCard({
  adapter,
  locale,
  id,
  canOperate,
  toast,
  onDiskChange,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  id: string;
  canOperate: boolean;
  toast?: ToastFn;
  onDiskChange?: (disk: { totalMb: number; cacheMb: number }) => void;
}) {
  const t = messages(locale);
  const [logs, setLogs] = useState("");
  const [notice, setNotice] = useState("");
  const [cleaning, setCleaning] = useState(false);
  const [disk, setDisk] = useState<{ totalMb: number; cacheMb: number } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async () => {
    try {
      const [logResult, diskResult] = await Promise.all([
        adapter.logs(id),
        adapter.disk(id),
      ]);
      setLogs(logResult ?? "");
      setDisk(diskResult);
      onDiskChange?.(diskResult);
      setError("");
    } catch (e) {
      setError(apiErrorText(e, t, t.loadFailed));
    } finally {
      setLoaded(true);
    }
  }, [adapter, id, t, onDiskChange]);
  useEffect(() => {
    void load();
  }, [load]);
  const skeletonVisible = useDelayedVisible(!loaded && !error);
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-xs text-muted-foreground">
          {t.diskUsage}
          {disk
            ? ` ${t.totalLabel} ${disk.totalMb} MB · ${t.cacheLabel} ${disk.cacheMb} MB`
            : ""}
        </p>
        <span className="flex gap-2">
          {canOperate && adapter.capabilities.cleanCache !== false && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={cleaning}
              onClick={async () => {
                setCleaning(true);
                setNotice("");
                try {
                  await adapter.cleanCache(id);
                  setNotice(t.cacheCleaned);
                  toast?.(t.cacheCleaned, "success");
                  await load();
                } catch (e) {
                  setError(apiErrorText(e, t, t.actionFailed));
                } finally {
                  setCleaning(false);
                }
              }}
            >
              {cleaning && <Loader2 className="animate-spin" />}
              {t.cleanCache}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void load()}
          >
            <RefreshCw /> {t.refresh}
          </Button>
        </span>
      </div>
      <div>
        {error && <p className="text-[13px] text-destructive">{error}</p>}
        {notice && (
          <p className="mb-2 text-[13px] text-muted-foreground">{notice}</p>
        )}
        {!loaded && !error ? (
          <Skeleton
            aria-hidden
            className={`h-24 w-full rounded-lg transition-opacity duration-200 motion-reduce:transition-none ${
              skeletonVisible ? "opacity-100" : "opacity-0"
            }`}
          />
        ) : (
          <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-muted/30 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">
            {logs || t.noLogs}
          </pre>
        )}
      </div>
    </div>
  );
}

export function SelfcheckDialog({
  locale,
  items,
  running,
  onClose,
}: {
  locale: Locale;
  items: SelfcheckItem[] | null;
  running: boolean;
  onClose: () => void;
}) {
  const t = messages(locale);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t.fingerprintSelfcheck}</DialogTitle>
        </DialogHeader>
        {items && items.length > 0 ? (
          <div className="grid max-h-96 gap-2 overflow-y-auto sm:grid-cols-2">
            {items.map((item) => (
              <div
                key={item.name}
                className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-muted/40"
              >
                <span className="font-mono font-medium">{item.name}</span>
                <span className="min-w-0 flex-1 truncate text-right font-mono text-muted-foreground">
                  {item.detail}
                </span>
                <Badge
                  variant={
                    item.status === "pass"
                      ? "default"
                      : item.status === "fail"
                        ? "destructive"
                        : "secondary"
                  }
                >
                  {item.status}
                </Badge>
              </div>
            ))}
          </div>
        ) : (
          <p className="py-3 text-[13px] text-muted-foreground">
            {running ? t.selfcheckNotRun : t.selfcheckNeedsRun}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function VaultDialog({
  adapter,
  profileId,
  locale,
  onClose,
}: {
  adapter: BrowserAdapter;
  profileId: string;
  locale: Locale;
  onClose: () => void;
}) {
  const t = messages(locale);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t.vaultCredentials}</DialogTitle>
        </DialogHeader>
        <VaultCredentials adapter={adapter} profileId={profileId} t={t} />
      </DialogContent>
    </Dialog>
  );
}

export function ExtensionsDialog({
  adapter,
  locale,
  id,
  canOperate,
  running,
  restartBusy,
  toast,
  onRestart,
  onCountChange,
  onClose,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  id: string;
  canOperate: boolean;
  running: boolean;
  restartBusy?: boolean;
  toast?: ToastFn;
  onRestart?: () => Promise<unknown> | void;
  onCountChange?: (count: number) => void;
  onClose: () => void;
}) {
  const t = messages(locale);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t.extensions}</DialogTitle>
        </DialogHeader>
        <ExtensionsCard
          adapter={adapter}
          locale={locale}
          id={id}
          canOperate={canOperate}
          toast={toast}
          onCountChange={onCountChange}
        />
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {t.extensionRestartHint}
          </p>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label={t.restartBrowser}
            title={t.restartBrowser}
            disabled={!canOperate || !running || restartBusy}
            onClick={() => void onRestart?.()}
          >
            {restartBusy ? (
              <Loader2 className="animate-spin" />
            ) : (
              <RotateCcw />
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function LogsDiskDialog({
  adapter,
  locale,
  id,
  canOperate,
  toast,
  onDiskChange,
  onClose,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  id: string;
  canOperate: boolean;
  toast?: ToastFn;
  onDiskChange?: (disk: { totalMb: number; cacheMb: number }) => void;
  onClose: () => void;
}) {
  const t = messages(locale);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t.logsDisk}</DialogTitle>
        </DialogHeader>
        <LogsDiskCard
          adapter={adapter}
          locale={locale}
          id={id}
          canOperate={canOperate}
          toast={toast}
          onDiskChange={onDiskChange}
        />
      </DialogContent>
    </Dialog>
  );
}
