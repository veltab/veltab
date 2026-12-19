/**
 * HTTP client for the in-container Firefox automation bridge (the
 * Firefox-based engine is driven through this process, not CDP).
 * Ported from the Go agent (internal/bridge): the /op envelope
 * error is returned verbatim, no retries.
 */

import { PORTS } from "@veltab/contract";
import type { Channel } from "./ports";

export class BridgeClient {
  constructor(private readonly channel: Channel) {}

  /** Invoke a bridge operation; returns the envelope's value. */
  async op(op: string, args: Record<string, unknown> = {}): Promise<unknown> {
    return this.doEnvelope("POST", "/op", { op, args });
  }

  /** Start the browser inside the bridge container. */
  async launch(args: Record<string, unknown> = {}): Promise<unknown> {
    return this.doEnvelope("POST", "/launch", args);
  }

  /** Ask the bridge to close the browser session. */
  async close(): Promise<void> {
    await this.doEnvelope("POST", "/close", {});
  }

  /** Probe the bridge; returns the decoded health object. */
  async health(): Promise<Record<string, unknown>> {
    const response = await this.channel.fetch(
      new Request("http://bridge/health"),
    );
    if (!response.ok) throw new Error(`bridge /health: HTTP ${response.status}`);
    return (await response.json()) as Record<string, unknown>;
  }

  /** Upload raw bytes under name for the bridge (identity blobs). */
  async putBlob(name: string, data: Uint8Array): Promise<void> {
    const response = await this.channel.fetch(
      new Request(`http://bridge/blob?name=${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: data as unknown as BodyInit,
      }),
    );
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`bridge /blob: HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
    }
  }

  private async doEnvelope(
    method: string,
    path: string,
    body: unknown,
  ): Promise<unknown> {
    const response = await this.channel.fetch(
      new Request(`http://bridge${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body) as unknown as BodyInit,
      }),
    );
    const raw = await response.text();
    let envelope: { error?: string; value?: unknown } = {};
    if (raw.trim()) {
      try {
        envelope = JSON.parse(raw) as { error?: string; value?: unknown };
      } catch {
        envelope = {};
      }
    }
    if (envelope.error) throw new Error(envelope.error);
    if (!response.ok) throw new Error(`bridge ${path}: HTTP ${response.status}`);
    return envelope.value;
  }
}

export { PORTS };
