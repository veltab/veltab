---
"@veltab/console": patch
"@veltab/contract": patch
---

Show live start progress while a browser starts: the current
pipeline stage, a ticking elapsed count from dispatch, and the
usual duration range from recent real starts (with a
"longer than usual" line past the range). The contract gains
the optional `startProgress` field on the profile resource;
editions that do not track it keep the plain starting label.
