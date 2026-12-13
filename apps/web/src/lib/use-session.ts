import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type User } from "@/lib/api";
import { browserAdapter } from "@/lib/adapter";
import { clearBrowserListCache } from "@veltab/console/browser-list";
import { messages, type Locale } from "@veltab/console/i18n";

/**
 * Session gate: loads /api/me on mount. `user` is undefined while
 * the check is in flight, null when signed out. Only a real 401
 * means signed out — network/timeout keeps the shell frame with a
 * retry (meError) instead of flashing the login page.
 */
export function useSession(locale: Locale, onLoaded: () => void): {
  user: User | null | undefined;
  setUser: (user: User | null | undefined) => void;
  meError: string;
  loadMe: () => Promise<void>;
} {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [meError, setMeError] = useState("");
  const meSeqRef = useRef(0);
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  const loadMe = useCallback(async () => {
    const seq = ++meSeqRef.current;
    setMeError("");
    try {
      // A hung /api/me must not pin the first screen on the skeleton
      // forever; 10s lands on the retry state. (The request layer
      // itself has no timeout yet — see api.ts.)
      const res = await Promise.race([
        api.me(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("timeout")), 10000),
        ),
      ]);
      if (seq !== meSeqRef.current) return;
      setUser(res.user);
      onLoadedRef.current();
    } catch (err) {
      if (seq !== meSeqRef.current) return;
      if (err instanceof ApiError && err.status === 401) {
        clearBrowserListCache(browserAdapter);
        setUser(null);
      } else setMeError(messages(localeRef.current).loadFailed);
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  return { user, setUser, meError, loadMe };
}
