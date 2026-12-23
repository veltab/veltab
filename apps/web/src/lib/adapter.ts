/**
 * The edition adapter: the shared http-adapter over /v1 with this
 * edition's capability flags. No hand-written adapter anymore.
 * Every flag below is backed by the local server: the gateway
 * serves search/pagination, camera, insights, and pinning, and the
 * service persists platform/screen, idle-stop, and auto-snapshot
 * settings (see the parity ledger in the private workspace).
 */
import { createHttpAdapter } from "@veltab/console/http-adapter";
import type { BrowserAdapter } from "@veltab/console/adapter";

export const browserAdapter: BrowserAdapter = createHttpAdapter({
  capabilities: {
    roles: true,
    backup: true,
    audit: true,
    cleanCache: true,
<<<<<<< HEAD
    platform: true,
    vault: true,
=======
    platformScreen: true,
    serverSearch: true,
    pagination: true,
    cameraPassthrough: true,
    idleAutoSnapshot: true,
    pin: true,
    proxyWhileRunning: true,
    insights: true,
>>>>>>> origin/main
  },
  // The local server serves /v1/account/events: passing the
  // WebSocket factory turns on the adapter's subscribeEvents, so
  // list/detail refresh live and the 120s poll stays as fallback.
  WebSocket,
});
