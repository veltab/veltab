---
"@veltab/console": patch
---

Add batch creation to the create-browser dialog. A quantity stepper (1–20) sits beside the name; above 1 the name becomes a base name and the browsers are created as `base-01` … `base-20`, with the first and last generated name previewed under the field. The batch shares one exit resolution (paste + save to library adds a single library entry), creates one browser at a time behind a progress line with a Stop button, records each failed item and continues — except the cloud's plan-limit refusal (`PROFILE_LIMIT_EXCEEDED`), which stops the batch at once — and ends on a summary (created count, stop reason, failed names with reasons) that the dialog stays open on. With "start immediately" on, the batch is created unstarted and started in one batch call. On editions that report a plan limit, the stepper is capped at the remaining plan slots and submit is disabled once the plan is full. New copy is translated in all 8 locales.
