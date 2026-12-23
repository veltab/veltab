/**
 * Account settings page (self-hosted host page): the signed-in
 * identity card plus the notification webhook settings shared
 * with the standalone notifications page. The local edition is
 * single-admin — the identity is read-only here, and the sign-in
 * password is the host's ADMIN_PASSWORD environment variable.
 */
import { Card, CardContent, CardHeader, CardTitle } from "@veltab/ui/components/ui/card";
import { PageHeader } from "@veltab/console/page-header";
import { messages, type Locale } from "@veltab/console/i18n";
import type { ToastFn } from "@veltab/console/toast";
import { useEffect, useState } from "react";
import { api, type User } from "@/lib/api";
import { NotificationsSettings } from "@/pages/notifications-page";

export function AccountPage({
  locale,
  toast,
  canOperate,
}: {
  locale: Locale;
  toast?: ToastFn;
  canOperate: boolean;
}) {
  const t = messages(locale);
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const me = await api.me();
        setUser(me.user);
      } catch {
        // The shell already gates on /v1/me; a failed re-read
        // just leaves the identity card empty.
      }
    })();
  }, []);

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-10 sm:px-6">
      <PageHeader title={t.accountSettings} />
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t.account}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5 text-[13px]">
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-muted-foreground">{t.username}</span>
              <span className="font-medium">{user?.username ?? "—"}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-muted-foreground">{t.role}</span>
              <span className="font-medium">{user?.role ?? "—"}</span>
            </div>
          </div>
          <p className="text-[13px] text-muted-foreground">{t.accountPasswordNote}</p>
        </CardContent>
      </Card>

      <div className="mt-4">
        <NotificationsSettings
          locale={locale}
          toast={toast}
          canOperate={canOperate}
        />
      </div>
    </div>
  );
}
