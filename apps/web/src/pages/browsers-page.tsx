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
import type { BrowserAdapter, BrowserProfile } from "@veltab/console/adapter";
import { BrowserList } from "@veltab/console/browser-list";
import { messages, type Locale } from "@veltab/console/i18n";
import type { ToastFn } from "@veltab/console/toast";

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
const CreateBrowserDialog = lazy(() =>
  import("@veltab/console/create-browser-dialog").then((m) => ({
    default: m.CreateBrowserDialog,
  })),
);

export type BackupDialogState =
  | { mode: "export" }
  | { mode: "import"; file: File }
  | null;

/**
 * Browsers page: shared list, detail (replaces the list while a
 * browser is open) and the create / backup dialogs. Selection and
 * reload state stay with the host so the command palette and the
 * shell navigation can drive them.
 */
export function BrowsersPage({
  adapter,
  locale,
  canOperate,
  toast,
  reloadKey,
  selectedId,
  profiles,
  creating,
  backupDialog,
  active = true,
  onCreate,
  onCloseCreate,
  onCreated,
  onOpen,
  onCloseDetail,
  onProfilesChange,
  onLoadError,
  onCloseBackup,
  onImported,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  canOperate: boolean;
  toast: ToastFn;
  reloadKey: number;
  selectedId: string | null;
  profiles: BrowserProfile[];
  creating: boolean;
  backupDialog: BackupDialogState;
  active?: boolean;
  onCreate?: () => void;
  onCloseCreate: () => void;
  onCreated: () => void;
  onOpen: (profile: BrowserProfile) => void;
  onCloseDetail: () => void;
  onProfilesChange: (profiles: BrowserProfile[]) => void;
  onLoadError: (error: unknown) => void;
  onCloseBackup: () => void;
  onImported: () => void;
}) {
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
          onCreate={onCreate}
          onOpen={onOpen}
          onProfilesChange={onProfilesChange}
          onLoadError={onLoadError}
          detailUrl={(p) =>
            `${location.origin}${location.pathname}#/browsers/${p.id}`
          }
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
            detailUrl={`${location.origin}${location.pathname}#/browsers/${selectedId}`}
          />
        </Suspense>
      )}
      {creating && (
        <Suspense fallback={null}>
          <CreateBrowserDialog
            adapter={adapter}
            locale={locale}
            open={creating}
            toast={toast}
            onClose={onCloseCreate}
            onCreated={onCreated}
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
            onImported={onImported}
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
  locale: Locale;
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
