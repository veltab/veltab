---
"@veltab/console": patch
---

The framed KasmVNC client URL now carries the clipboard
direction switches: control sessions set `clipboard_up=true`
and `clipboard_down=true`; watch sessions pin both to `false`.
With its control bar hidden, the client defaults both
directions off, which silently dropped the shell's Paste (the
client's `clipboardsnd` handler is gated on `clipboardUp`) and
its `clipboardrx` reports to the shell — clipboard transfer in
the player could never work. Watch stays off in both
directions: no input goes up from a watcher, and the shell
discards `clipboardrx` outside control mode anyway.
