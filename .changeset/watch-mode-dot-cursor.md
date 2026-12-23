---
"@veltab/console": patch
---

Watch mode no longer swallows the mouse pointer: the framed
KasmVNC client URL now carries `show_dot=true` for watch
sessions, so the client's dot-cursor fallback marks the pointer
position while the server sends its fully transparent view-only
cursor. Control sessions pin `show_dot=false`; they receive the
real server cursor.
