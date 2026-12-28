---
"@veltab/console": patch
---

The double-buffered watch <-> control switch now promotes
the pending frame only once it has painted real content
(ADR-0050). The client's `connected` report fires at
handshake time, seconds before the first frame lands on the
small container, so promoting on it showed the new frame's
black canvas for exactly that long. A content gate samples
the pending frame's canvas until it demonstrably holds a
picture (with a bounded cap for genuinely black desktops,
and an automatic fallback where the sample cannot run), and
the "Switching" badge now spans the whole wait over the
still-live picture.
