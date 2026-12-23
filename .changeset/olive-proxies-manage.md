---
"@veltab/browser": patch
"@veltab/contract": patch
"@veltab/gateway": patch
"@veltab/console": patch
---

Add the proxy library to the open-source edition: a standalone
proxy inventory served at /v1/proxies (CRUD, single + batch
connectivity tests through the edition exit probe, bind/unbind
onto profiles) with the same wire shape as the hosted edition.
Profile records gain a proxyId binding (create/patch accept it,
direct proxyUri edits detach it), the shared console gains a
proxies page, a create-dialog library picker and a detail-page
rebind control behind the new `proxies` adapter capability, and
the self-hosted server stores proxy URIs encrypted at rest
(AES-256-GCM, cloud-identical enc:v2 envelope).
