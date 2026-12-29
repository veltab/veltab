---
"@veltab/console": patch
---

Live completion for starts that finish outside a request path:
the console now understands the backend's payload-free
`profile-changed` invalidation (a state flip written by a runtime
write-back or a background reconciler) and answers it with a
refetch — list and rail reload, the detail page reloads the
matching profile — instead of sitting on stale state until the
120 s fallback poll. While any visible profile is `starting`,
the list and detail pages poll at a 4 s cadence (full loads on
the list, whose version stamp cannot see stage transitions), so
stage progression renders live and the completion lands within
seconds; the 120 s cadence resumes when nothing is starting.
The create dialog's placement-region submit mapping is also
extracted into a unit-tested pure helper: an explicit region is
sent verbatim, Auto sends nothing.
