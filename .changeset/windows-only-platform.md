---
"@veltab/contract": patch
"@veltab/browser": patch
"@veltab/gateway": patch
"@veltab/console": patch
---

The fingerprint platform is fixed to Windows at creation (ADR-0048).
The contract drops `platform` from `CreateProfileRequest` and
`UpdateProfileRequest` (the profile resource keeps serving the
stored value); `BrowserService` writes `windows` for new records
and no longer applies platform patches; the gateway stops
forwarding the field. In the console, the create dialog loses its
platform selector and the detail page shows the platform
read-only; the `platform` capability is removed (the screen-size
fields stay, still gated on `platformScreen`).
