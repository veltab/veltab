/**
 * Snapshots dialog (@veltab/console): list / create / restore /
 * delete with confirmation, over the BrowserAdapter.
 */
import { Button } from "@veltab/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@veltab/ui/components/ui/dialog";
import { Input } from "@veltab/ui/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@veltab/ui/components/ui/tooltip";
import { Camera, ExternalLink, Loader2, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { BrowserAdapter, BrowserSnapshot } from "./adapter";
import { apiErrorText } from "./api-error";
import { ErrorRetry, formatDate, ListSkeleton } from "./browser-shared";
import { ConfirmDialog } from "./confirm-dialog";
import { messages, type Locale } from "./i18n/index";
import type { ToastFn } from "./toast";

export function SnapshotsDialog({
  adapter,
  locale,
  profileId,
  profileName,
  canOperate = true,
  toast,
  snapshotsUrl,
  onClose,
  onChanged,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  profileId: string;
  profileName: string;
  canOperate?: boolean;
  toast?: ToastFn;
  /** This panel's own URL (/browsers/<id>/snapshots) for the
   * per-entry open-in-new-tab action, when the host routes it. */
  snapshotsUrl?: string;
  onClose: () => void;
  onChanged?: () => Promise<void> | void;
}) {
  const t = messages(locale);
  const [snapshots, setSnapshots] = useState<BrowserSnapshot[] | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmAction, setConfirmAction] = useState<{
    kind: "restore" | "delete";
    snapshot: BrowserSnapshot;
    label: string;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      setSnapshots(await adapter.listSnapshots(profileId));
      setError("");
    } catch (e) {
      setSnapshots([]);
      setError(apiErrorText(e, t, t.loadFailed));
    }
  }, [adapter, profileId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
      await onChanged?.();
      if (done) toast?.(done, "success");
    } catch (e) {
      setError(apiErrorText(e, t, t.actionFailed));
    } finally {
      setBusy(false);
    }
  };

  const snapshotLabel = (snapshot: BrowserSnapshot) =>
    snapshot.kind === "pre-restore"
      ? t.preRestore
      : snapshot.label || snapshot.id;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t.snapshots} · {profileName}
          </DialogTitle>
        </DialogHeader>
        {canOperate && (
          <div className="flex gap-2">
            <Input
              placeholder={t.snapshotLabel}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !busy) {
                  void act(async () => {
                    await adapter.createSnapshot(profileId, label.trim());
                    setLabel("");
                  }, t.snapshotCreated);
                }
              }}
            />
            <Button
              type="button"
              className="shrink-0"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await adapter.createSnapshot(profileId, label.trim());
                  setLabel("");
                }, t.snapshotCreated)
              }
            >
              {busy ? <Loader2 className="animate-spin" /> : <Camera />}
              {t.newSnapshot}
            </Button>
          </div>
        )}
        {error && (
          <ErrorRetry message={error} retryLabel={t.retry} onRetry={load} />
        )}
        {snapshots === null && <ListSkeleton rows={2} />}
        {snapshots !== null && !snapshots.length && !error && (
          <p className="py-4 text-center text-[13px] text-muted-foreground">
            {t.noSnapshots}
          </p>
        )}
        <div className="max-h-80 space-y-1.5 overflow-y-auto">
          {(snapshots ?? []).map((snapshot) => (
            <div
              key={snapshot.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-1.5 transition-colors hover:bg-muted/40"
            >
              <span className="min-w-0 truncate text-[13px] font-medium">
                {snapshotLabel(snapshot)}
              </span>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {formatDate(snapshot.createdAt)}
                {snapshot.sizeBytes != null &&
                  ` · ${(snapshot.sizeBytes / 1024 / 1024).toFixed(1)} MB`}
              </span>
              <span className="flex-1" />
              {snapshotsUrl && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      asChild
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t.openInNewTab}
                    >
                      <a
                        href={snapshotsUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <ExternalLink />
                      </a>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{t.openInNewTab}</TooltipContent>
                </Tooltip>
              )}
              {canOperate && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      setConfirmAction({
                        kind: "restore",
                        snapshot,
                        label: snapshotLabel(snapshot),
                      })
                    }
                  >
                    {t.restore}
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t.delete}
                    disabled={busy}
                    onClick={() =>
                      setConfirmAction({
                        kind: "delete",
                        snapshot,
                        label: snapshotLabel(snapshot),
                      })
                    }
                  >
                    <Trash2 />
                  </Button>
                </>
              )}
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t.cancel}
          </Button>
        </DialogFooter>
      </DialogContent>
      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.kind === "restore"
            ? t.confirmRestore(confirmAction.label)
            : t.confirmDeleteSnapshot(confirmAction?.label ?? "")
        }
        confirmLabel={confirmAction?.kind === "restore" ? t.restore : t.delete}
        cancelLabel={t.cancel}
        destructive={confirmAction?.kind !== "restore"}
        busy={busy}
        onClose={() => setConfirmAction(null)}
        onConfirm={() => {
          const target = confirmAction;
          if (!target) return;
          void act(
            () =>
              target.kind === "restore"
                ? adapter.restoreSnapshot(profileId, target.snapshot.id)
                : adapter.deleteSnapshot(profileId, target.snapshot.id),
            target.kind === "restore" ? t.snapshotRestored : undefined,
          ).then(() => setConfirmAction(null));
        }}
      />
    </Dialog>
  );
}
