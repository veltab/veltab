---
"@veltab/console": patch
---

Detail header, list actions and detail URLs reworked. The profile
detail header drops its pop-out (open-in-new-tab) button and orders
its actions: activity bell, Snapshots, Restart, divider, Start/Stop
last. `BrowserDetail` no longer takes a `detailUrl` prop; hosts now
pass `detailUrlFor(id)` plus optional `urlTab` / `urlDialog` route
state, and detail sub-views are addressable URLs
(/browsers/<id>/assets, /snapshots, /vault, /extensions, /logs,
/fingerprint). The browsers list surfaces card actions: a pin
toggle and an open-in-new-tab anchor in the card header corner
cluster (pin, new tab, status pill) and in the list-row action
area, plus Restart/Stop icon shortcuts for running profiles in
the card footer and the row actions; the overflow menu keeps every
item. The detail rail entries and the snapshot rows gained the
same open-in-new-tab anchor, and the Assets inspector entries
(Snapshots, Secure store, Extensions, Logs & disk) gained one
beside their open-in-place chevron.
