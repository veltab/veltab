/**
 * PageDriver: one page-operation surface over every engine's
 * automation channel. The gateway's page tools (and the profile
 * screenshot route) consume this interface only; each engine
 * supplies an implementation — Chromium over CDP (this file),
 * Firefox over the in-image bridge (BridgeClient). Two rules
 * hold for every implementation:
 *
 * - Pointer and keyboard input is dispatched through the
 *   engine's native input channel, so the page sees trusted
 *   events (isTrusted=true). Script-dispatched synthetic events
 *   (element.click(), dispatchEvent, value assignment) are never
 *   used for input: challenge pages reject them outright.
 * - evaluate is a read/escape hatch (state reads, DOM signals),
 *   never an input path.
 *
 * The operation set mirrors exactly what the MCP page tools call
 * today; refs come from snapshot() and round-trip into click /
 * type unchanged (same walker, same DOM order).
 */

import {
  CdpSession,
  cdpClosePage,
  cdpCreatePage,
  cdpDialPage,
  cdpListPages,
  type CdpPage,
} from "./cdp";
import type { Channel } from "./ports";

/** One interactive element from a page snapshot. */
export interface PageElement {
  /** Stable within one snapshot; pass back to click / type. */
  ref: number;
  tag: string;
  type: string;
  text: string;
  /** Element center, in page (CSS pixel) coordinates. */
  x: number;
  y: number;
}

/** One open page target (tab). */
export interface PageTab {
  id: string;
  title: string;
  url: string;
}

/** Where a click lands: a snapshot ref, a CSS selector, or a point. */
export type ClickTarget =
  | { ref: number }
  | { selector: string }
  | { x: number; y: number };

/** Where typing lands: a snapshot ref or a CSS selector. */
export type TypeTarget = { ref: number } | { selector: string };

export interface TypeOptions {
  /**
   * Clear the field before typing. Selector targets default to
   * true (the tools' current behavior); ref targets always
   * replace, matching the tools' value-assignment semantics.
   */
  clear?: boolean;
  /** Press Enter after typing (form submit). Default false. */
  submit?: boolean;
}

export interface WaitForQuery {
  text?: string;
  selector?: string;
  /** Default 10s. */
  timeoutMs?: number;
}

/**
 * The page operations the MCP tools need, engine-neutral. One
 * driver is bound to one page target; tab operations address the
 * profile's other targets through the same channel.
 */
export interface PageDriver {
  /** Navigate the bound page; rejects on a navigation error. */
  navigate(url: string): Promise<void>;
  /** Run a script in the page and return its value (reads only). */
  evaluate(expression: string): Promise<unknown>;
  /** JPEG screenshot of the bound page. */
  screenshot(): Promise<Uint8Array>;
  /** Interactive elements with refs and center coordinates. */
  snapshot(): Promise<PageElement[]>;
  /** Trusted click (native input channel) at the target. */
  click(target: ClickTarget): Promise<void>;
  /** Focus the target with a trusted click, then type text. */
  type(target: TypeTarget, text: string, opts?: TypeOptions): Promise<void>;
  /** Wheel scroll by dy pixels (negative scrolls up). */
  scroll(dy: number): Promise<void>;
  /** Poll until text or selector appears; rejects on timeout. */
  waitFor(query: WaitForQuery): Promise<void>;
  /** Visible page text, truncated to maxChars (default 10000). */
  pageText(maxChars?: number): Promise<string>;
  listTabs(): Promise<PageTab[]>;
  openTab(url: string): Promise<PageTab>;
  closeTab(id: string): Promise<void>;
  activateTab(id: string): Promise<void>;
  /** Release the underlying session. */
  close(): void;
}

/**
 * The snapshot walker: interactive elements in DOM order with
 * center coordinates. Refs are indices into this list, so a
 * snapshot -> click/type round-trip is stable as long as the
 * page does not change in between. Shared verbatim with the
 * gateway's current inline copy; the gateway migration deletes
 * its copy and imports this one.
 */
export const PAGE_WALKER_SCRIPT = `(() => {
  const nodes = document.querySelectorAll(
    'a, button, input, select, textarea, [role="button"], [role="link"], [role="checkbox"], [role="textbox"], [onclick], [tabindex]'
  );
  return Array.from(nodes).filter((el) => {
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && el.getClientRects().length > 0;
  }).map((el, index) => {
    const rect = el.getBoundingClientRect();
    return {
      ref: index + 1,
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || '',
      text: (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 120),
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2),
    };
  });
})()`;

const WAIT_POLL_MS = 200;
const WAIT_DEFAULT_TIMEOUT_MS = 10_000;

/** CDP modifier bitmask (Alt=1, Ctrl=2, Meta=4, Shift=8). */
const MODIFIER_CTRL = 2;

/**
 * The Chromium PageDriver: one dialed CDP page session plus the
 * channel (tab operations ride the /json endpoints). All input
 * goes through Input.dispatchMouseEvent / dispatchKeyEvent /
 * insertText — trusted events, byte-for-byte the channel a real
 * user's input takes.
 */
export class CdpPageDriver implements PageDriver {
  constructor(
    private readonly session: CdpSession,
    private readonly channel: Channel,
  ) {}

  async navigate(url: string): Promise<void> {
    await this.session.navigate(url);
  }

  async evaluate(expression: string): Promise<unknown> {
    return this.session.evaluate(expression);
  }

  async screenshot(): Promise<Uint8Array> {
    return this.session.screenshot();
  }

  async snapshot(): Promise<PageElement[]> {
    return (await this.session.evaluate(PAGE_WALKER_SCRIPT)) as PageElement[];
  }

  async click(target: ClickTarget): Promise<void> {
    const point = await this.resolvePoint(target, "selector not found");
    await this.mouseClick(point.x, point.y);
  }

  async type(
    target: TypeTarget,
    text: string,
    opts: TypeOptions = {},
  ): Promise<void> {
    const point = await this.resolvePoint(target, "element not found");
    // Ref targets replace the field's value (the tools assign
    // el.value); selector targets clear unless told not to.
    const clear = "ref" in target ? true : (opts.clear ?? true);
    await this.mouseClick(point.x, point.y);
    if (clear) {
      await this.keyTap("a", "KeyA", 65, MODIFIER_CTRL);
      await this.keyTap("Backspace", "Backspace", 8);
    }
    if (text) {
      await this.session.call("Input.insertText", { text });
    }
    if (opts.submit) {
      await this.keyTap("Enter", "Enter", 13);
    }
  }

  async scroll(dy: number): Promise<void> {
    const viewport = (await this.session.evaluate(
      "({ w: window.innerWidth, h: window.innerHeight })",
    )) as { w: number; h: number };
    await this.session.call("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: Math.round(viewport.w / 2),
      y: Math.round(viewport.h / 2),
      deltaX: 0,
      deltaY: dy,
    });
  }

  async waitFor(query: WaitForQuery): Promise<void> {
    const timeoutMs = query.timeoutMs ?? WAIT_DEFAULT_TIMEOUT_MS;
    const hitScript = `(() => {
      const hit = ${JSON.stringify(query.text ?? "")}
        ? (document.body && document.body.innerText.includes(${JSON.stringify(query.text ?? "")}))
        : Boolean(document.querySelector(${JSON.stringify(query.selector ?? "")}));
      return Boolean(hit);
    })()`;
    const started = Date.now();
    for (;;) {
      if (await this.session.evaluate(hitScript)) return;
      if (Date.now() - started > timeoutMs) {
        throw new Error("wait_for timeout");
      }
      await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
    }
  }

  async pageText(maxChars = 10_000): Promise<string> {
    const text = await this.session.evaluate(
      `document.body ? document.body.innerText.slice(0, ${maxChars}) : ""`,
    );
    return typeof text === "string" ? text : "";
  }

  async listTabs(): Promise<PageTab[]> {
    return (await cdpListPages(this.channel)).map(toPageTab);
  }

  async openTab(url: string): Promise<PageTab> {
    return toPageTab(await cdpCreatePage(this.channel, url));
  }

  async closeTab(id: string): Promise<void> {
    await cdpClosePage(this.channel, id);
  }

  async activateTab(id: string): Promise<void> {
    // Dialing the target attaches a session, which brings the
    // tab to the front (the gateway's current activate behavior).
    const session = await cdpDialPage(this.channel, id);
    session.close();
  }

  close(): void {
    this.session.close();
  }

  /** Resolve a click/type target to page coordinates. */
  private async resolvePoint(
    target: ClickTarget | TypeTarget,
    selectorError: string,
  ): Promise<{ x: number; y: number }> {
    if ("x" in target) return { x: target.x, y: target.y };
    if ("ref" in target) {
      const elements = await this.snapshot();
      const element = elements.find((el) => el.ref === target.ref);
      if (!element) {
        throw new Error(`ref ${target.ref} not found; run snapshot first`);
      }
      return { x: element.x, y: element.y };
    }
    const point = (await this.session.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(target.selector)});
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return {
        x: Math.round(rect.x + rect.width / 2),
        y: Math.round(rect.y + rect.height / 2),
      };
    })()`)) as { x: number; y: number } | null;
    if (!point) throw new Error(selectorError);
    return point;
  }

  /** One trusted left click: move, press, release at (x, y). */
  private async mouseClick(x: number, y: number): Promise<void> {
    await this.session.call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
    });
    await this.session.call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await this.session.call("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }

  /** One trusted key tap (down + up), optionally with modifiers. */
  private async keyTap(
    key: string,
    code: string,
    virtualKeyCode: number,
    modifiers?: number,
  ): Promise<void> {
    const base = {
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode,
      ...(modifiers !== undefined ? { modifiers } : {}),
    };
    await this.session.call("Input.dispatchKeyEvent", {
      type: "keyDown",
      ...base,
    });
    await this.session.call("Input.dispatchKeyEvent", {
      type: "keyUp",
      ...base,
    });
  }
}

function toPageTab(page: CdpPage): PageTab {
  return { id: page.id, title: page.title, url: page.url };
}

/**
 * Dial a page target on the channel and bind a driver to it
 * (tabId empty = the first page target) — the PageDriver
 * counterpart of the gateway's withCdp dial step.
 */
export async function cdpPageDriver(
  channel: Channel,
  tabId = "",
): Promise<CdpPageDriver> {
  const session = await cdpDialPage(channel, tabId);
  return new CdpPageDriver(session, channel);
}
