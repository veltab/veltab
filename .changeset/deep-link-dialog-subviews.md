---
"@veltab/console": patch
---

Fix dialog sub-view deep links never opening on a cold load:
navigating directly to /browsers/<id>/snapshots (or /vault,
/extensions, /logs) rendered the detail page with no dialog.
BrowserDetail's profile-reset effect runs on mount, after the
URL-sync effect, and its unconditional dialog clear undid the
urlDialog seed; the sync effect only refires when the prop
changes, which a cold load never does again. Tab sub-views
(/assets, /fingerprint) were unaffected because the reset never
touches the inspector tab. The reset now reseeds the dialog
from the current URL value, so all four dialog sub-views open
on cold load while hand-opened and hand-closed dialogs are
still never overridden by a stale URL.
