/**
 * Backup export/import dialog (@veltab/console) over the optional
 * adapter.backup capability. Export downloads the returned Blob;
 * import takes a file chosen by the host.
 */
import { Button } from "@veltab/ui/components/ui/button";
import { Checkbox } from "@veltab/ui/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@veltab/ui/components/ui/dialog";
import { Input } from "@veltab/ui/components/ui/input";
import { Label } from "@veltab/ui/components/ui/label";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import type { BrowserAdapter } from "./adapter";
import { apiErrorText } from "./api-error";
import { messages, type Locale } from "./i18n/index";
import type { ToastFn } from "./toast";

export function BackupDialog({
  adapter,
  locale,
  mode,
  file,
  toast,
  onClose,
  onImported,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  mode: "export" | "import";
  /** Import source file (mode=import). */
  file?: File;
  toast?: ToastFn;
  onClose: () => void;
  onImported?: () => Promise<void> | void;
}) {
  const t = messages(locale);
  const [password, setPassword] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!adapter.backup) return;
    setBusy(true);
    try {
      if (mode === "export") {
        const blob = await adapter.backup.export(password);
        if (blob) {
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `veltab-backup-${new Date().toISOString().slice(0, 10)}.tar.gz${password ? ".enc" : ""}`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }
        toast?.(t.backupDownloaded, "success");
      } else if (file) {
        const result = await adapter.backup.import(file, password, overwrite);
        await onImported?.();
        toast?.(t.backupResult(result.restored, result.skipped), "success");
      }
      onClose();
    } catch (e) {
      toast?.(
        apiErrorText(
          e,
          t,
          mode === "export" ? t.backupFailed : t.restoreFailed,
        ),
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {mode === "export" ? t.exportBackup : t.importBackup}
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void submit();
          }}
        >
          {mode === "import" && file && (
            <p className="truncate font-mono text-xs text-muted-foreground">
              {file.name}
            </p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="backup-password">{t.backupPassword}</Label>
            <Input
              id="backup-password"
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {mode === "export"
                ? t.backupPasswordHint
                : t.restorePasswordHint}
            </p>
          </div>
          {mode === "import" && (
            <label className="flex cursor-pointer items-start gap-2 text-[13px]">
              <Checkbox
                className="mt-0.5"
                checked={overwrite}
                onCheckedChange={(checked) => setOverwrite(checked === true)}
              />
              <span>
                {t.overwriteExisting}
                <span className="block text-xs text-muted-foreground">
                  {t.overwriteHint}
                </span>
              </span>
            </label>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              {t.cancel}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {mode === "export" ? t.exportBackup : t.importBackup}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
