---
"@veltab/contract": patch
---

Correct the feature-matrix entry for `local-user-management`: the cloud
evidence pointed at `changePassword`, which the hosted edition no longer
provides after password authentication was removed. The entry now names
display-name editing instead of password changes and cites the
`/v1/admin/users` route as its cloud evidence.
