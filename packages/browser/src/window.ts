import { cdpDialPage, cdpListPages, type Channel } from "@veltab/host";

/**
 * Maximize the first page window of a running Chromium profile.
 *
 * The Chromium engine sizes its initial window to the persona's
 * available screen at creation time, ignoring the launch flags
 * (--window-size, --start-maximized) and the window_placement the
 * guest entrypoint normalized in Preferences before launch: a
 * profile whose persona screen is smaller than the desktop opens
 * as a small floating window, and the browser then persists that
 * geometry back over the normalized placement. The placement
 * rewrite alone therefore cannot hold; the window state has to be
 * enforced on the live browser once it is up. A bounds change made
 * through CDP after creation is honored and kept.
 *
 * Throws on any transport or protocol failure; callers treat this
 * as best-effort display state, never a start failure.
 */
export async function maximizeFirstWindow(channel: Channel): Promise<void> {
  const pages = await cdpListPages(channel);
  const page =
    pages.find((candidate) => candidate.webSocketDebuggerUrl !== "") ??
    pages[0];
  if (!page) throw new Error("no page target");
  const session = await cdpDialPage(channel, page.id);
  try {
    const got = (await session.call("Browser.getWindowForTarget", {
      targetId: page.id,
    })) as { windowId?: unknown } | null;
    const windowId = got?.windowId;
    if (typeof windowId !== "number") {
      throw new Error("no window for target");
    }
    await session.call("Browser.setWindowBounds", {
      windowId,
      bounds: { windowState: "maximized" },
    });
  } finally {
    session.close();
  }
}
