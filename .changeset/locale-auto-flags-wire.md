---
"@veltab/contract": patch
"@veltab/console": patch
---

Carry the profile locale auto flags on the wire: `ProfileResource`
gains optional `timezoneAuto` / `languageAuto`, and the console's
HTTP adapter maps them into `BrowserProfile`. The detail page's
timezone/language rows already render an "Auto (follow exit IP)"
option from these flags; without the mapping they always showed
the stored concrete value as if it were pinned, so an auto
profile could not be told apart from a pinned one — and switching
it back to Auto looked like a no-op.
