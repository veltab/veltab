import { useCallback, useEffect, useRef, useState } from "react";

export type Page = "browsers" | "proxies" | "vault" | "api-keys" | "audit" | "design-system" | "notifications" | "account";

export function pageFromHash(): Page {
  const hash = window.location.hash.replace(/^#\/?/, "");
  switch (hash) {
    case "proxies":
    case "vault":
    case "api-keys":
    case "audit":
    case "design-system":
    case "notifications":
    case "account":
      return hash;
    default:
      return "browsers";
  }
}

export function browserIdFromHash(hash = window.location.hash): string | null {
  const match = /^browsers\/(.+)$/.exec(hash.replace(/^#\/?/, ""));
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return match[1]!;
  }
}

/**
 * State routing with keep-alive visited flags, the design-system
 * hash mirror, per-page window-scroll memory and the top progress
 * pulse for transitions that actually load.
 */
export function usePageRouting() {
  // Scroll is window-level; keep-alive pages stay mounted but
  // hidden, so remember each surface's offset and restore it on
  // return instead of landing wherever the shorter page clamped to.
  const listScrollRef = useRef(0);
  const pageScrollRef = useRef<Partial<Record<Page, number>>>({});
  const [navigating, setNavigating] = useState(false);
  const navigatingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Top progress bar (AppShell `navigating`, itself delayed 150ms):
  // only for transitions that actually load — entering the shell,
  // first visit to a page. Keep-alive switches and opening a
  // browser with known list data are instant and stay bar-free.
  const pulseNavigating = useCallback(() => {
    setNavigating(true);
    if (navigatingTimerRef.current) clearTimeout(navigatingTimerRef.current);
    navigatingTimerRef.current = setTimeout(() => setNavigating(false), 1200);
  }, []);
  useEffect(
    () => () => {
      if (navigatingTimerRef.current) clearTimeout(navigatingTimerRef.current);
    },
    [],
  );
  const [initialBrowserId] = useState<string | null>(() => browserIdFromHash());
  const [page, setPageState] = useState<Page>(() => pageFromHash());
  const [visited, setVisited] = useState<Record<Page, boolean>>(() => {
    const initial = pageFromHash();
    return {
      browsers: true,
      proxies: initial === "proxies",
      vault: initial === "vault",
      "api-keys": initial === "api-keys",
      audit: initial === "audit",
      "design-system": initial === "design-system",
      notifications: initial === "notifications",
      account: initial === "account",
    };
  });
  const setPage = useCallback((next: Page) => {
    setPageState(next);
    setVisited((prev) => (prev[next] ? prev : { ...prev, [next]: true }));
    const hash = next === "browsers" ? "" : `#/${next}`;
    if (window.location.hash !== hash) {
      history.replaceState(
        null,
        "",
        hash || window.location.pathname + window.location.search,
      );
    }
  }, []);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [setPage]);

  const restoreScroll = useCallback(
    (y: number) => requestAnimationFrame(() => window.scrollTo(0, y)),
    [],
  );

  return {
    page,
    initialBrowserId,
    setPage,
    visited,
    navigating,
    pulseNavigating,
    listScrollRef,
    pageScrollRef,
    restoreScroll,
  };
}
