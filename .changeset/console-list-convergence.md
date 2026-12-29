---
"@veltab/console": patch
---

Converge profile list fetching in the shared HTTP adapter: full list calls now share one in-flight request per parameter set and reuse the result for 3 s, so a page mount (shell counters + list page + detail rail) costs one list request instead of three or more. Conditional (knownVersion) calls never read that cache — they always ask the server, so the 120 s fallback poll's notModified flow is unchanged — and profile mutations invalidate the cache by generation, so state changes still reflect immediately. The detail rail's fallback poll now passes knownVersion like the list page (one conditional request per cycle instead of a full multi-page refetch), and BrowserList no longer depends on the host's onLoadError callback identity, which could refire the full list on every render cycle.
