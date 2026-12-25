---
"@veltab/ui": patch
---

Fix `calendar.tsx` so `@veltab/ui` compiles under
`noPropertyAccessFromIndexSignature`: react-day-picker's `Modifiers` is
a string index signature (`Record<string, boolean>`), so
`CalendarDayButton` now reads its flags with bracket access instead of
dot access (TS4111). No runtime behavior or appearance change; this
removes the need for consumers to relax the flag.
