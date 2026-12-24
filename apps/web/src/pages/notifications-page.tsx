/**
 * Notifications page (self-hosted host page): the notify webhook
 * card — URL, signing secret, enable switch, event subscription,
 * test send, secret rotation — plus the delivery log. Mirrors the
 * cloud account page's webhook card; the settings live on
 * /v1/me, deliveries on /v1/notifyDeliveries. The settings body
 * (NotificationsSettings) is shared with the account settings
 * page, which embeds it under the identity card.
 */
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@veltab/ui/components/ui/card";
import { Checkbox } from "@veltab/ui/components/ui/checkbox";
import { Input } from "@veltab/ui/components/ui/input";
import { Label } from "@veltab/ui/components/ui/label";
import { Switch } from "@veltab/ui/components/ui/switch";
import { PageHeader } from "@veltab/console/page-header";
import { formatDate } from "@veltab/console/browser-shared";
import { messages, type Locale } from "@veltab/console/i18n";
import type { ToastFn } from "@veltab/console/toast";
import { useCallback, useEffect, useState } from "react";
import { api, type NotifyDelivery } from "@/lib/api";

const LIFECYCLE_EVENTS = ["profile_started", "profile_stopped", "lease_force_acquired"] as const;

export function NotificationsPage({
  locale,
  toast,
  canOperate,
}: {
  locale: Locale;
  toast?: ToastFn;
  canOperate: boolean;
}) {
  const t = messages(locale);
  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-10 sm:px-6">
      <PageHeader title={t.notifications} />
      <NotificationsSettings
        locale={locale}
        toast={toast}
        canOperate={canOperate}
      />
    </div>
  );
}

/** The webhook settings + delivery log, without a page frame. */
export function NotificationsSettings({
  locale,
  toast,
  canOperate,
}: {
  locale: Locale;
  toast?: ToastFn;
  canOperate: boolean;
}) {
  const t = messages(locale);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [configured, setConfigured] = useState(false);
  const [secretUnreadable, setSecretUnreadable] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [events, setEvents] = useState<string[] | null>(null);
  const [revealedSecret, setRevealedSecret] = useState("");
  const [deliveries, setDeliveries] = useState<NotifyDelivery[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const eventLabel = (event: string): string =>
    event === "profile_started"
      ? t.notifyEventProfileStarted
      : event === "profile_stopped"
        ? t.notifyEventProfileStopped
        : event === "lease_force_acquired"
          ? t.notifyEventLeaseForceAcquired
          : t.notifyEventTest;

  const loadDeliveries = useCallback(async () => {
    try {
      const body = await api.notifyDeliveries();
      setDeliveries(body.deliveries);
    } catch {
      // The log is auxiliary; the settings card stays usable.
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const me = await api.me();
        setUrl(me.notifyWebhookUrl ?? "");
        setConfigured(me.notifyWebhookConfigured);
        setSecretUnreadable(me.notifyWebhookSecretUnreadable);
        setEnabled(me.notifyWebhookEnabled);
        setEvents(me.notifyWebhookEvents);
      } catch {
        // Ignore initial fetch errors; saving re-reads state.
      }
      await loadDeliveries();
    })();
  }, [loadDeliveries]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError("");
    try {
      await fn();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy("");
    }
  };

  const subscribed = (event: string): boolean => events === null || events.includes(event);

  const toggleEvent = (event: string, on: boolean) => {
    const current = new Set(events ?? LIFECYCLE_EVENTS);
    if (on) current.add(event);
    else current.delete(event);
    setEvents(current.size === LIFECYCLE_EVENTS.length ? null : [...current]);
  };

  return (
    <>
      {error && <p className="mb-3 text-[13px] text-destructive">{error}</p>}
      {secretUnreadable && (
        <p className="mb-3 text-[13px] text-destructive">{t.notifySecretUnreadable}</p>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t.notifyWebhook}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="notify-url">URL</Label>
            <Input
              id="notify-url"
              className="font-mono"
              placeholder="https://hooks.example.com/veltab"
              value={url}
              disabled={!canOperate}
              onChange={(event) => setUrl(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="notify-secret">{t.notifyWebhookSecret}</Label>
            <Input
              id="notify-secret"
              type="password"
              autoComplete="new-password"
              placeholder={configured ? "••••••••" : ""}
              value={secret}
              disabled={!canOperate}
              onChange={(event) => setSecret(event.target.value)}
            />
          </div>
          {revealedSecret && (
            <div className="space-y-1 rounded-md border border-border p-2.5">
              <p className="text-[12px] text-muted-foreground">{t.notifySecretOnce}</p>
              <Input
                readOnly
                className="font-mono"
                value={revealedSecret}
                onFocus={(event) => event.target.select()}
              />
            </div>
          )}
          <div className="flex items-center gap-2">
            <Switch
              id="notify-enabled"
              checked={enabled}
              disabled={!canOperate}
              onCheckedChange={setEnabled}
            />
            <Label htmlFor="notify-enabled">{t.notifyEnabled}</Label>
          </div>
          <div className="space-y-1.5">
            <p className="text-[13px] font-medium">{t.notifyEvents}</p>
            {LIFECYCLE_EVENTS.map((event) => (
              <div key={event} className="flex items-center gap-2">
                <Checkbox
                  id={`notify-event-${event}`}
                  checked={subscribed(event)}
                  disabled={!canOperate}
                  onCheckedChange={(checked) => toggleEvent(event, checked === true)}
                />
                <Label htmlFor={`notify-event-${event}`}>{eventLabel(event)}</Label>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!canOperate || busy === "save"}
              onClick={() =>
                void run("save", async () => {
                  const view = await api.updateNotify({
                    notifyWebhookUrl: url.trim() || null,
                    ...(secret ? { notifyWebhookSecret: secret } : {}),
                    notifyWebhookEnabled: enabled,
                    notifyWebhookEvents: events,
                  });
                  setConfigured(view.notifyWebhookConfigured);
                  setSecretUnreadable(view.notifyWebhookSecretUnreadable);
                  setSecret("");
                  setRevealedSecret("");
                  toast?.(t.saved);
                })
              }
            >
              {t.save}
            </Button>
            <Button
              variant="outline"
              disabled={!canOperate || busy === "test" || !url.trim()}
              onClick={() =>
                void run("test", async () => {
                  await api.notifyTest();
                  toast?.(t.saved);
                  await loadDeliveries();
                })
              }
            >
              {t.notifyTest}
            </Button>
            <Button
              variant="outline"
              disabled={!canOperate || busy === "secret"}
              onClick={() =>
                void run("secret", async () => {
                  const result = await api.notifySecret();
                  setRevealedSecret(result.secret);
                  setConfigured(true);
                  setSecretUnreadable(false);
                })
              }
            >
              {t.notifyGenerateSecret}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle className="text-base">{t.notifyDeliveries}</CardTitle>
        </CardHeader>
        <CardContent>
          {deliveries.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">{t.notifyDeliveriesEmpty}</p>
          ) : (
            <ul className="divide-y divide-border">
              {deliveries.map((delivery) => (
                <li
                  key={delivery.id}
                  className="flex flex-wrap items-center gap-2 py-2 text-[13px]"
                >
                  <Badge variant={delivery.status === "delivered" ? "secondary" : "destructive"}>
                    {delivery.status === "delivered" ? t.notifyDelivered : t.notifyFailed}
                  </Badge>
                  <span className="font-medium">{eventLabel(delivery.event)}</span>
                  <span className="text-muted-foreground">
                    {formatDate(delivery.at)} · ×{delivery.attempts}
                    {delivery.statusCode !== null ? ` · ${delivery.statusCode}` : ""}
                  </span>
                  {delivery.error && (
                    <span className="w-full truncate text-destructive">{delivery.error}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}
