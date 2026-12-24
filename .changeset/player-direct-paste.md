---
"@veltab/console": patch
---

Direct paste in the remote player: pressing Ctrl+V in control
mode now pastes the local clipboard into the remote session in
one step. The shell intercepts the keydown, reads the local
clipboard under that user gesture, and posts a new
"clipboardpaste" message; the Kasm client sets the remote
clipboard from the text and then injects the Ctrl+V keystroke
into the RFB session, so the text lands in the focused remote
field. A rejected or empty clipboard read posts nothing and
the keystroke stays a plain Ctrl+V against the remote
clipboard. Cmd+V is not intercepted, and watch mode never
intercepts. The toolbar Paste button is unchanged (clipboard
transfer only) and remains the fallback for touch devices and
denied clipboard permissions.

The matching client-side handler lives in kasm-client
(app/ui.js), which is not a workspace package: it ships baked
into the browser image and does not flow through Changesets.
