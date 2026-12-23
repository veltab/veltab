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
    apiKeys: true,
    cleanCache: true,
    platform: true,
  },
});
