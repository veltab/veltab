---
"@veltab/gateway": patch
"@veltab/contract": patch
---

Make the published packages compile under
`noPropertyAccessFromIndexSignature`: index-signature values in the
gateway vault service and the contract check script are now read and
written with bracket access instead of dot access. No behavior change.
