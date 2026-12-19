import { useEffect, useState } from "react";

/**
 * Theme state: index.html sets the initial class before first
 * paint; trust it so the first React render matches what is
 * already on screen. An explicit user choice persists to
 * localStorage and stops following the OS preference.
 */
export function useTheme(): {
  theme: "dark" | "light";
  setTheme: (next: "dark" | "light") => void;
} {
  const [explicitTheme, setExplicitTheme] = useState<boolean>(() => {
    const saved = localStorage.getItem("veltab-theme");
    return saved === "light" || saved === "dark";
  });
  const [theme, setThemeState] = useState<"dark" | "light">(() => {
    if (document.documentElement.classList.contains("dark")) return "dark";
    if (document.documentElement.classList.contains("light")) return "light";
    const saved = localStorage.getItem("veltab-theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia?.("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  });
  const setTheme = (next: "dark" | "light") => {
    setExplicitTheme(true);
    setThemeState(next);
  };

  useEffect(() => {
    if (explicitTheme || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = (e: MediaQueryListEvent) =>
      setThemeState(e.matches ? "light" : "dark");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [explicitTheme]);

  useEffect(() => {
    document.documentElement.classList.remove("dark", "light");
    document.documentElement.classList.add(theme);
    if (explicitTheme) localStorage.setItem("veltab-theme", theme);
  }, [theme, explicitTheme]);

  return { theme, setTheme };
}
