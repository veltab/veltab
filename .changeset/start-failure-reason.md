---
"@veltab/contract": patch
"@veltab/console": patch
---

Profile resources can now carry the backend-recorded start failure
(`startFailure`: failing stage, recorded error, time). The console
shows that reason on failed instance cards and rows and in the
detail page status strip, instead of a bare "Start failed" with
the cause visible nowhere.
