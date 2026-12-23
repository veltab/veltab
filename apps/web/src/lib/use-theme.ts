import { useEffect, useState } from "react";

export type ThemeMode = "auto" | "light" | "dark";

function systemTheme(): "dark" | "light" {
  return window.matchMedia?.("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

/**
 * Theme state: index.html sets the initial class before first
 * paint; trust it so the first React render matches what is
 * already on screen. The mode persists to localStorage as
 * "auto" | "light" | "dark" (a saved "light"/"dark" is that
 * explicit mode; no saved value means "auto"). In auto mode the
 * resolved theme follows the OS preference live; an explicit
 * mode resolves immediately and stops following.
 */
export function useTheme(): {
  theme: "dark" | "light";
  setTheme: (next: "dark" | "light") => void;
  mode: ThemeMode;
  setMode: (next: ThemeMode) => void;
} {
  const [mode, setModeState] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem("veltab-theme");
    return saved === "light" || saved === "dark" || saved === "auto"
      ? saved
      : "auto";
  });
  const [theme, setThemeState] = useState<"dark" | "light">(() => {
    if (document.documentElement.classList.contains("dark")) return "dark";
    if (document.documentElement.classList.contains("light")) return "light";
    const saved = localStorage.getItem("veltab-theme");
    if (saved === "light" || saved === "dark") return saved;
    return systemTheme();
  });

  const setMode = (next: ThemeMode) => {
    setModeState(next);
    setThemeState(next === "auto" ? systemTheme() : next);
  };
  const setTheme = (next: "dark" | "light") => setMode(next);

  useEffect(() => {
    if (mode !== "auto" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = (e: MediaQueryListEvent) =>
      setThemeState(e.matches ? "light" : "dark");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [mode]);

  useEffect(() => {
    document.documentElement.classList.remove("dark", "light");
    document.documentElement.classList.add(theme);
    localStorage.setItem("veltab-theme", mode);
  }, [theme, mode]);

  return { theme, setTheme, mode, setMode };
}
