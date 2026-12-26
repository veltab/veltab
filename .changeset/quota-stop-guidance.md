---
"@veltab/console": patch
"@veltab/contract": patch
---

Quota-stop guidance and the billing catalog for the console:

- `ProfileResource` (contract) and the console adapter's
  `BrowserProfile` now carry `stopReason`; the HTTP adapter maps it
  through. When the hours quota stopped a browser
  (`active_hours_limit` / `overage_cap`), the instance list (cards
  and rows) and the detail page show the reason in plain language
  plus a [Buy hour pack] action instead of a bare "Stopped".
- New `@veltab/console/quota-gate` contract: hosts provide
  `QuotaGateActions` (buy hour pack / upgrade plan / optional
  enable-overage, the latter only with a card on file) via
  `QuotaGateContext`. Starting a browser with zero available hours
  now opens a console-rendered dialog with exactly those three
  actions instead of a toast; hosts without the quota gate keep
  the legacy upgrade-gate flow.
- `AppShell` gains a pinned `sidebarAccountSlot` above the account
  menu for always-visible account state (e.g. a low-balance line);
  the popover-only `accountSummary` is unchanged.
- The i18n catalog absorbs the Cloud billing copy (145 `billing*`
  keys in all 8 locales, previously a cloud-side zh/en supplement),
  the zh-CN/zh-TW money-page nav labels become
  用量明细/账单管理 (用量明細/帳單管理）, and the orphaned trial
  keys (`trialBadge`, `trialDaysLeft`, `trialHours`, `trialNote`)
  are removed — the trial model no longer exists.
