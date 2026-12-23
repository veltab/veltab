---
"@veltab/console": patch
---

Fix ConsoleApp context provider never mounting in keep-alive pages mode: the provider now wraps the app shell, so pages rendered by the shell (self-hosted console) can use useConsoleApp instead of throwing on first render after login.
