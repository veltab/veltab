---
"@veltab/contract": patch
"@veltab/console": patch
---

Profiles can now carry a cloud placement region chosen at creation
(`placementRegion` on the create request and the profile resource,
from the new `PLACEMENT_REGIONS` catalog of Durable Object location
hints; null/absent = automatic placement). The console gains a
`placementRegions` capability: editions that enable it show a region
selector for cloud placement in the create dialog and display the
chosen region on the instance card and the detail hosting row. The
region is a placement preference the platform weighs against
routing, capacity, and image availability — not a guarantee — and
it is fixed at creation.
