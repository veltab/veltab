---
"@veltab/console": patch
---

Show the recorded exit on the browser detail page without a manual check. The Runtime "Exit" row now displays the detected exit already recorded on the bound proxy-library entry (country · city, with the IP and timezone as detail parts) as soon as the page opens, instead of "—". A fresh successful proxy check still takes precedence with its "connected" badge and latency; recorded data is not a live result and never shows that badge.
