/**
 * Minimal type declarations for @novnc/novnc (the package ships no
 * types). Covers only the RFB surface the remote player uses; see
 * the upstream docs/API.md for the full API.
 */
declare module "@novnc/novnc" {
  export interface RFBOptions {
    shared?: boolean;
    credentials?: { username?: string; password?: string; target?: string };
    repeaterID?: string;
    viewOnly?: boolean;
    focusOnClick?: boolean;
    clipViewport?: boolean;
    dragViewport?: boolean;
    scaleViewport?: boolean;
    resizeSession?: boolean;
    showDotCursor?: boolean;
    background?: string;
    qualityLevel?: number;
    compressionLevel?: number;
    wsProtocols?: string[];
  }

  export interface RFBDisconnectEvent extends CustomEvent {
    detail: { clean: boolean };
  }

  export interface RFBClipboardEvent extends CustomEvent {
    detail: { text: string };
  }

  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, urlOrChannel: string, options?: RFBOptions);
    viewOnly: boolean;
    focusOnClick: boolean;
    clipViewport: boolean;
    dragViewport: boolean;
    scaleViewport: boolean;
    resizeSession: boolean;
    showDotCursor: boolean;
    background: string;
    qualityLevel: number;
    compressionLevel: number;
    readonly capabilities: Record<string, boolean>;
    disconnect(): void;
    focus(): void;
    blur(): void;
    clipboardPasteFrom(text: string): void;
    sendCredentials(credentials: { username?: string; password?: string; target?: string }): void;
    sendKey(keysym: number, code: string, down?: boolean): void;
    sendCtrlAltDel(): void;
    addEventListener(type: "connect", listener: (event: CustomEvent) => void): void;
    addEventListener(type: "disconnect", listener: (event: RFBDisconnectEvent) => void): void;
    addEventListener(type: "clipboard", listener: (event: RFBClipboardEvent) => void): void;
    addEventListener(type: string, listener: EventListener): void;
    removeEventListener(type: string, listener: EventListener): void;
  }
}
