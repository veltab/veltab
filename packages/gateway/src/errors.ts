/**
 * AIP-193 error plumbing, shared by every gateway route. Errors
 * cross the wire as { error: { code, message, status, details? } }
 * with machine-readable reasons in details[0] (ErrorInfo).
 */

import { ERROR_STATUS_HTTP, type ErrorStatus } from "@veltab/contract";

/** An error that knows its wire shape. Throw from routes/middleware. */
export class ApiError extends Error {
  constructor(
    readonly status: ErrorStatus,
    message: string,
    readonly reason?: string,
    readonly metadata?: Record<string, string>,
  ) {
    super(message);
    this.name = "ApiError";
  }

  get httpCode(): number {
    return ERROR_STATUS_HTTP[this.status];
  }

  toBody() {
    const body: import("@veltab/contract").ApiErrorBody["error"] = {
      code: this.httpCode,
      message: this.message,
      status: this.status,
    };
    if (this.reason) {
      body.details = [
        {
          "@type": "type.googleapis.com/google.rpc.ErrorInfo",
          reason: this.reason,
          domain: "veltab.app",
          metadata: this.metadata ?? {},
        },
      ];
    }
    return { error: body };
  }
}

/** HTTP status of any thrown error per the AIP-193 mapping. */
export function httpCodeOf(error: unknown): number {
  if (error instanceof ApiError) return error.httpCode;
  return ERROR_STATUS_HTTP.INTERNAL;
}

/** Serialize any thrown error into the wire body. */
export function errorBodyOf(error: unknown): import("@veltab/contract").ApiErrorBody["error"] {
  if (error instanceof ApiError) return error.toBody().error;
  const message = error instanceof Error ? error.message : "internal error";
  return { code: 500, message, status: "INTERNAL" };
}
