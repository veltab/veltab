---
"@veltab/console": patch
---

Fix the shared audit page crashing when an entry's detail is not a string. The adapter contract types `AuditEntry.detail` as `string | null`, but a backend can return a structured JSON object (platform actions carry object payloads); the page rendered the value directly as a React child, which throws "Objects are not valid as a React child". The detail cell now formats defensively via `formatAuditDetail`: strings pass through, missing or empty values render "—", and any other value is rendered as compact JSON.
