import { useCallback, useEffect, useRef, useState } from "react";

export type Page = "browsers" | "proxies" | "vault" | "api-keys" | "audit" | "design-system" | "notifications" | "account";

/**
 * Addressable sub-view of a profile detail, carried as the third
 * path segment: /browsers/<id>/<view>. "fingerprint" and "assets"
 * select the inspector tab; the rest open the matching dialog.
 */
export type DetailView =
  | "fingerprint"
  | "assets"
  | "snapshots"
  | "vault"
  | "extensions"
  | "logs";

const DETAIL_VIEWS: readonly string[] = [
  "fingerprint",
  "assets",
  "snapshots",
  "vault",
  "extensions",
  "logs",
];

export function pageFromPath(pathname = window.location.pathname): Page {
  const segment = pathname.split("/").filter(Boolean)[0] ?? "";
  switch (segment) {
    case "proxies":
    case "vault":
    case "api-keys":
    case "audit":
    case "design-system":
    case "notifications":
    case "account":
      return segment;
    default:
      return "browsers";
  }
}

export interface BrowserRoute {
  id: string;
  view: DetailView | null;
}

export function browserRouteFromPath(
  pathname = window.location.pathname,
): BrowserRoute | null {
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] !== "browsers" || !segments[1]) return null;
  let id = segments[1];
  try {
    id = decodeURIComponent(id);
  } catch {
    // Not valid percent-encoding; keep the raw segment.
  }
  const view =
    segments[2] && DETAIL_VIEWS.includes(segments[2])
      ? (segments[2] as DetailView)
      : null;
  return { id, view };
}

export function pagePath(page: Page): string {
  return page === "browsers" ? "/browsers" : `/${page}`;
}

export function browserPath(id: string, view?: DetailView | null): string {
  const base = `/browsers/${encodeURIComponent(id)}`;
  return view ? `${base}/${view}` : base;
}

/**
 * Path routing (History API) with keep-alive visited flags,
 * per-page window-scroll memory and the top progress pulse for
 * transitions that actually load. The URL is the source of truth:
 * in-app navigation pushes entries, popstate re-derives the page,
 * the open browser and its sub-view from the path, so Back and
 * Forward walk the same states the app navigated through. There
 * is deliberately no hash fallback — an old `#/...` link simply
 * lands on the browsers page like any other unmatched route.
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
  const [page, setPageState] = useState<Page>(() => pageFromPath());
  const [browserId, setBrowserIdState] = useState<string | null>(
    () => browserRouteFromPath()?.id ?? null,
  );
  const [detailView, setDetailViewState] = useState<DetailView | null>(
    () => browserRouteFromPath()?.view ?? null,
  );
  const [visited, setVisited] = useState<Record<Page, boolean>>(() => {
    const initial = pageFromPath();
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

  const markVisited = useCallback((next: Page) => {
    setVisited((prev) => (prev[next] ? prev : { ...prev, [next]: true }));
  }, []);

  const pushPath = useCallback((path: string) => {
    if (window.location.pathname !== path) {
      history.pushState(null, "", path);
    }
  }, []);

  const setPage = useCallback(
    (next: Page) => {
      setPageState(next);
      markVisited(next);
      setBrowserIdState(null);
      setDetailViewState(null);
      pushPath(pagePath(next));
    },
    [markVisited, pushPath],
  );

  const setBrowserId = useCallback(
    (id: string | null) => {
      if (id === null) {
        setBrowserIdState(null);
        setDetailViewState(null);
        pushPath(pagePath("browsers"));
        return;
      }
      setPageState("browsers");
      markVisited("browsers");
      setBrowserIdState(id);
      setDetailViewState(null);
      pushPath(browserPath(id));
    },
    [markVisited, pushPath],
  );

  useEffect(() => {
    const onPopState = () => {
      const next = pageFromPath();
      const route = browserRouteFromPath();
      setPageState(next);
      markVisited(next);
      setBrowserIdState(route?.id ?? null);
      setDetailViewState(route?.view ?? null);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [markVisited]);

  const restoreScroll = useCallback(
    (y: number) => requestAnimationFrame(() => window.scrollTo(0, y)),
    [],
  );

  return {
    page,
    browserId,
    detailView,
    setPage,
    setBrowserId,
    visited,
    navigating,
    pulseNavigating,
    listScrollRef,
    pageScrollRef,
    restoreScroll,
  };
}
