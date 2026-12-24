---
"@veltab/console": patch
---

Direct paste now works from the player's natural posture.
The framed KasmVNC client intercepts Ctrl+V in its own
document (control mode), holds the keystroke, and asks the
shell for the local clipboard text over a new
"clipboardreq"/"clipboardres" postMessage pair; the shell
answers with the clipboard text (or an empty value, which
releases the keystroke as a plain remote Ctrl+V). The
existing parent-document handler stays for the
shell-focused posture, and the toolbar Paste button remains
the fallback.
