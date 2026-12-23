---
"@veltab/browser": patch
"@veltab/gateway": patch
"@veltab/console": patch
"@veltab/contract": patch
---

Self-hosted event outlets: `BrowserService.start()`/`stop()` now publish `profile-upserted` domain events like the other lifecycle writes; the gateway gains optional `notify` (lifecycle webhook events) and `profileChanged` (lease-write upserts) dependencies; the console adds the notify-webhook settings strings in all 8 locales; the feature matrix marks `notify-webhook` done and registers `account-events`.
