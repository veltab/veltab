/**
 * A minimal Chrome DevTools Protocol client over a runtime
 * Channel. HTTP endpoints (/json/*) ride the channel fetch; page
 * sessions ride the channel WebSocket. Ported from the Go agent
 * (internal/cdp) with the same call semantics (30s call timeout,
 * error-object mapping, navigation via errorText).
 */

import { DEFAULTS } from "@veltab/contract";
import type { Channel, WsLike } from "./ports";

/** One browser tab target from the CDP HTTP endpoint. */
export interface CdpPage {
  id: string;
  title: string;
  url: string;
  type: string;
  webSocketDebuggerUrl: string;
}

const callTimeoutMs = 30_000;

/** Page targets from /json/list (type "page" only). */
export async function cdpListPages(channel: Channel): Promise<CdpPage[]> {
  const response = await channel.fetch(new Request("http://cdp/json/list"));
  if (!response.ok) throw new Error(`cdp /json/list: HTTP ${response.status}`);
  const pages = (await response.json()) as CdpPage[];
  return pages.filter((page) => page.type === "page");
}

/** Open a new page target at targetURL (PUT /json/new). */
export async function cdpCreatePage(channel: Channel, targetUrl: string): Promise<CdpPage> {
  const response = await channel.fetch(
    new Request(`http://cdp/json/new?${encodeURIComponent(targetUrl)}`, {
      method: "PUT",
    }),
  );
  if (!response.ok) throw new Error(`cdp /json/new: HTTP ${response.status}`);
  return (await response.json()) as CdpPage;
}

/** Close a page target (GET /json/close/<id>). */
export async function cdpClosePage(channel: Channel, id: string): Promise<void> {
  const response = await channel.fetch(
    new Request(`http://cdp/json/close/${encodeURIComponent(id)}`),
  );
  if (!response.ok) throw new Error(`cdp /json/close: HTTP ${response.status}`);
}

/**
 * The first page target showing real web content (http/https).
 * Probes that read page-visible state must prefer such a page: on
 * about:blank content scripts do not run, so a blank first tab
 * reports values the user's real tabs never see.
 */
export function pickWebPage(pages: CdpPage[]): CdpPage | undefined {
  return pages.find(
    (page) => page.url.startsWith("http://") || page.url.startsWith("https://"),
  );
}

export class CdpError extends Error {
  constructor(
    readonly method: string,
    readonly code: number | null,
    message: string,
  ) {
    super(`cdp ${method}${code !== null ? ` error ${code}` : ""}: ${message}`);
    this.name = "CdpError";
  }
}

/** One CDP websocket session (JSON-RPC multiplexing). */
export class CdpSession {
  private nextId = 0;
  private readonly pending = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly listeners = new Map<string, ((params: unknown) => void)[]>();
  private closed = false;

  constructor(
    private readonly ws: WsLike,
    private readonly dispose: () => void,
  ) {
    ws.onmessage = (event) => this.handleMessage(String(event.data));
    ws.onclose = () => this.handleClose();
    ws.onerror = () => this.handleClose();
  }

  private handleMessage(text: string): void {
    let msg: {
      id?: number;
      method?: string;
      result?: unknown;
      params?: unknown;
      error?: { code?: number; message?: string };
    };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.id !== undefined && msg.id !== 0) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (msg.error && (msg.error.message || msg.error.code !== undefined)) {
        pending.reject(
          new CdpError("", msg.error.code ?? null, msg.error.message ?? "unknown error"),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }
    if (msg.method) {
      for (const listener of this.listeners.get(msg.method) ?? []) {
        listener(msg.params);
      }
    }
  }

  private handleClose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      pending.reject(new Error("cdp session closed"));
    }
    this.pending.clear();
  }

  /** Invoke a CDP method and resolve its result. */
  call(method: string, params?: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error(`cdp ${method}: session closed`));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CdpError(method, null, "timeout"));
      }, callTimeoutMs);
      this.pending.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(new CdpError(method, error instanceof CdpError ? error.code : null, error.message));
        },
      });
      this.ws.send(JSON.stringify(params !== undefined ? { id, method, params } : { id, method }));
    });
  }

  /** Register an event listener. */
  on(method: string, listener: (params: unknown) => void): void {
    const list = this.listeners.get(method) ?? [];
    list.push(listener);
    this.listeners.set(method, list);
  }

  /** Runtime.evaluate with returnByValue; throws on page exceptions. */
  async evaluate(expression: string): Promise<unknown> {
    const result = (await this.call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as {
      result?: { value?: unknown };
      exceptionDetails?: {
        text?: string;
        exception?: { description?: string };
      };
    };
    if (result.exceptionDetails) {
      const description =
        result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "page exception";
      throw new Error(description);
    }
    return result.result?.value;
  }

  /**
   * Page.navigate; Chrome reports navigation failures in the
   * result's errorText rather than as a CDP error.
   */
  async navigate(targetUrl: string): Promise<void> {
    const result = (await this.call("Page.navigate", { url: targetUrl })) as {
      errorText?: string;
    };
    if (result.errorText) throw new Error(`page navigate: ${result.errorText}`);
  }

  async reload(): Promise<void> {
    await this.call("Page.reload");
  }

  /** JPEG screenshot at the contract's quality. */
  async screenshot(): Promise<Uint8Array> {
    const capture = () =>
      this.call("Page.captureScreenshot", {
        format: "jpeg",
        quality: DEFAULTS.screenshotQuality,
      }) as Promise<{ data?: string }>;
    let result: { data?: string };
    try {
      result = await capture();
    } catch (error) {
      // The guest compositor intermittently stops producing
      // frames after window visibility transitions (KasmVNC
      // desktop resizes, minimize/restore): the renderer stays
      // responsive but a capture waits out its full timeout
      // (WP6 tail 4, reproduced in-image). Nudge the page to the
      // front — which restarts frame production — and retry once.
      if (
        !(error instanceof CdpError) ||
        !error.message.endsWith(": timeout")
      ) {
        throw error;
      }
      await this.call("Page.bringToFront").catch(() => undefined);
      result = await capture();
    }
    return decodeBase64(result.data ?? "");
  }

  close(): void {
    this.closed = true;
    this.ws.close();
    this.dispose();
  }
}

/**
 * Dial a page target (tabID or first page) and open a CDP session
 * through the channel WebSocket.
 */
export async function cdpDialPage(
  channel: Channel,
  tabId = "",
): Promise<CdpSession> {
  if (!channel.webSocket) {
    throw new Error("runtime channel does not support WebSocket sessions");
  }
  const pages = await cdpListPages(channel);
  const page = tabId
    ? pages.find((candidate) => candidate.id === tabId)
    : pages.find((candidate) => candidate.webSocketDebuggerUrl !== "");
  if (!page) throw new Error("no page target");
  const ws = await channel.webSocket(`/devtools/page/${page.id}`);
  return new CdpSession(ws, () => undefined);
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export type { WsLike };
