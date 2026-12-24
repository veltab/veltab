import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@veltab/ui/components/ui/sidebar";
import { Download, Upload } from "lucide-react";
import { lazy, Suspense, type RefObject } from "react";
import { LazyFallback } from "@/components/first-paint";
import { useConsoleApp } from "@veltab/console/console-app";
import type { BrowserProfile } from "@veltab/console/adapter";
import { BrowserList } from "@veltab/console/browser-list";
import { messages } from "@veltab/console/i18n";

// Route-level code splits: detail and the backup dialog are not on
// the first-paint path, so they load on demand.
const BrowserDetail = lazy(() =>
  import("@veltab/console/browser-detail").then((m) => ({
    default: m.BrowserDetail,
  })),
);
const BackupDialog = lazy(() =>
  import("@veltab/console/backup-dialog").then((m) => ({
    default: m.BackupDialog,
  })),
);

export type BackupDialogState =
  | { mode: "export" }
  | { mode: "import"; file: File }
  | null;

/**
 * Browsers page: the shared list, the detail (replaces the list
 * while a browser is open) and the OSS backup dialog. Adapter,
 * locale, toast, live profiles and reload state come from the
 * ConsoleApp context — the host keeps only selection and the
 * backup dialog.
 */
export function BrowsersPage({
  selectedId,
  detailView,
  backupDialog,
  active = true,
  onOpen,
  onCloseDetail,
  onLoadError,
  onCloseBackup,
}: {
  selectedId: string | null;
  /** Sub-view from the detail URL's third segment, if any. */
  detailView?: import("@/lib/use-page-routing").DetailView | null;
  backupDialog: BackupDialogState;
  active?: boolean;
  onOpen: (profile: BrowserProfile) => void;
  onCloseDetail: () => void;
  onLoadError: (error: unknown) => void;
  onCloseBackup: () => void;
}) {
  const { adapter, locale, canOperate, toast, reloadKey, profiles, onProfilesChange, bumpReload } =
    useConsoleApp();
  return (
    <>
      <div className={selectedId ? "hidden" : undefined}>
        <BrowserList
          adapter={adapter}
          locale={locale}
          canOperate={canOperate}
          toast={toast}
          reloadKey={reloadKey}
          active={active}
          onOpen={onOpen}
          onProfilesChange={onProfilesChange}
          onLoadError={onLoadError}
          detailUrl={(p) => `${location.origin}/browsers/${p.id}`}
        />
      </div>
      {selectedId && (
        <Suspense fallback={<LazyFallback />}>
          <BrowserDetail
            adapter={adapter}
            locale={locale}
            profileId={selectedId}
            initialProfile={profiles.find((p) => p.id === selectedId) ?? null}
            canOperate={canOperate}
            toast={toast}
            onBack={onCloseDetail}
            onSelectProfile={(id) => {
              const p = profiles.find((x) => x.id === id);
              if (p) {
                onOpen(p);
              } else {
                void adapter
                  .get(id)
                  .then(onOpen)
                  .catch(() => {});
              }
            }}
            detailUrlFor={(id) => `${location.origin}/browsers/${id}`}
            urlTab={
              detailView === "assets" || detailView === "fingerprint"
                ? detailView
                : undefined
            }
            urlDialog={
              detailView === "snapshots" ||
              detailView === "vault" ||
              detailView === "extensions" ||
              detailView === "logs"
                ? detailView
                : detailView === null
                  ? null
                  : undefined
            }
          />
        </Suspense>
      )}
      {backupDialog && (
        <Suspense fallback={null}>
          <BackupDialog
            adapter={adapter}
            locale={locale}
            mode={backupDialog.mode}
            file={backupDialog.mode === "import" ? backupDialog.file : undefined}
            toast={toast}
            onClose={onCloseBackup}
            onImported={bumpReload}
          />
        </Suspense>
      )}
    </>
  );
}

/** Sidebar block (admin only): backup export / restore entry points. */
export function BackupSidebarExtra({
  locale,
  restoreRef,
  onExport,
  onImportFile,
}: {
  locale: import("@veltab/console/i18n").Locale;
  restoreRef: RefObject<HTMLInputElement | null>;
  onExport: () => void;
  onImportFile: (file: File) => void;
}) {
  const t = messages(locale);
  return (
    <SidebarGroup className="border-t border-sidebar-border">
      <SidebarGroupContent>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton tooltip={t.backup} onClick={onExport}>
              <Download />
              <span>{t.backup}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <input
              ref={restoreRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) onImportFile(f);
              }}
            />
            <SidebarMenuButton
              tooltip={t.restore}
              onClick={() => restoreRef.current?.click()}
            >
              <Upload />
              <span>{t.restore}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

