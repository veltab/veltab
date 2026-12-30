---
"@veltab/console": patch
---

Reorganize the profile detail inspector by task: the Runtime tab now leads with the proxy section, followed by lifecycle settings (start URL, resident, idle stop), single-line identity facts, and a compact metrics strip; the fingerprint check moves to the top of the Fingerprint tab; the third tab is renamed to "Access" and split into Connection (CDP / Playwright / MCP) and Assets groups. The timezone/language select trigger now truncates as one text unit so the value never runs under the chevron or a neighbouring row action. Delete moves from the footer into the overflow menu as a destructive item, and fields the API rejects while running carry a short stop-first hint in their section header.
