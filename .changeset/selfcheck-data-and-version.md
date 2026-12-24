---
"@veltab/host": patch
"@veltab/browser": patch
---

Fix two defects a live selfcheck run exposed. In @veltab/host,
connectSidecarData now resolves the per-start snapshot token
from Runtime.snapshotTokenOf when the caller passes none — the
sidecar bearer-checks every route but /health, so token-less
direct callers (the local selfcheck among them) were rejected
401 by a healthy sidecar; an explicit token still wins. In
@veltab/browser, the version selfcheck item is recalibrated:
the UA-CH full version must still equal the binary version
exactly, while the UA string now also passes in stock Chrome's
reduced <major>.0.0.0 form instead of failing against the full
binary version.
