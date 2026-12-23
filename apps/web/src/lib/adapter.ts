/**
 * The edition adapter: the shared http-adapter over /v1 with this
 * edition's capability flags. No hand-written adapter anymore.
 */
import { createHttpAdapter } from "@veltab/console/http-adapter";
import type { BrowserAdapter } from "@veltab/console/adapter";

export const browserAdapter: BrowserAdapter = createHttpAdapter({
  capabilities: {
    roles: true,
    backup: true,
    audit: true,
    cleanCache: true,
    platform: true,
  },
  // The local server serves /v1/account/events: passing the
  // WebSocket factory turns on the adapter's subscribeEvents, so
  // list/detail refresh live and the 120s poll stays as fallback.
  WebSocket,
});
