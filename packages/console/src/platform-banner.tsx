/**
 * Platform banner (@veltab/console): dismissible announcement
 * (dismissed title remembered in localStorage) and maintenance
 * mode notice. The host fetches platform state and passes it in.
 */
import { Button } from "@veltab/ui/components/ui/button";
import { cn } from "@veltab/ui/lib/utils";
import { X } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { messages, type Locale } from "./i18n/index";

const Markdown = lazy(() =>
  import("./markdown").then((m) => ({ default: m.Markdown })),
);

export interface PlatformState {
  announcement: {
    title: string;
    body: string;
    level: "info" | "warning";
  } | null;
  maintenanceMode: boolean;
  maintenanceMessage: string;
}

export function PlatformBanner({
  locale,
  platform,
}: {
  locale: Locale;
  platform: PlatformState | null;
}) {
  const t = messages(locale);
  const [dismissedTitle, setDismissedTitle] = useState<string | null>(null);
  useEffect(() => {
    setDismissedTitle(localStorage.getItem("veltab-announcement-dismissed"));
  }, []);
  if (!platform) return null;
  const announcement = platform.announcement;
  const announcementKey = announcement
    ? announcement.title || announcement.body
    : "";
  const showAnnouncement =
    announcement !== null && dismissedTitle !== announcementKey;
  if (!showAnnouncement && !platform.maintenanceMode) return null;
  return (
    <>
      {platform.maintenanceMode && (
        <div className="mb-5 rounded-lg border border-warning/40 bg-warning-muted px-4 py-3 text-sm text-warning-muted-foreground">
          <p className="font-semibold">{t.maintenanceMode}</p>
          {platform.maintenanceMessage && (
            <p className="mt-0.5 whitespace-pre-wrap">
              {platform.maintenanceMessage}
            </p>
          )}
        </div>
      )}
      {showAnnouncement && announcement && (
        <div
          className={cn(
            "mb-5 flex items-start gap-3 rounded-lg border px-4 py-3 text-sm",
            announcement.level === "warning"
              ? "border-warning/40 bg-warning-muted text-warning-muted-foreground"
              : "border-info/40 bg-info-muted text-info-muted-foreground",
          )}
        >
          <div className="min-w-0 flex-1">
            {announcement.title && (
              <p className="font-semibold">{announcement.title}</p>
            )}
            {announcement.body && (
              <Suspense
                fallback={
                  <p className="mt-0.5 whitespace-pre-wrap">
                    {announcement.body}
                  </p>
                }
              >
                <Markdown className="mt-0.5">{announcement.body}</Markdown>
              </Suspense>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t.dismissAnnouncement}
            onClick={() => {
              localStorage.setItem(
                "veltab-announcement-dismissed",
                announcementKey,
              );
              setDismissedTitle(announcementKey);
            }}
          >
            <X />
          </Button>
        </div>
      )}
    </>
  );
}
