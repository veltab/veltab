---
"@veltab/console": patch
---

Console i18n catalog absorbs the payment-rail strings (Stripe/Alipay rail labels, Alipay handoff copy, daily-usage labels) in all 8 locales, and `ConsoleApp` now forwards the `sidebarAccountSlot` prop to `AppShell` so hosts can pin a block above the account menu without going through `sidebarExtra`.
