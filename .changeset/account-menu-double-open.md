---
"@veltab/console": patch
---

Fix the account menu opening twice: the sidebar and mobile top bar
instances shared one open state, so both panels rendered at once.
Each instance now owns its open state.
