/**
 * Light, dark, or whatever the system says.
 *
 * The choice is stored in localStorage and applied as <html data-theme="…">.
 * With no attribute the CSS follows prefers-color-scheme. index.html applies
 * the stored choice before the first paint, so a dark-mode user never sees a
 * white flash while the app loads.
 */
import { useSyncExternalStore } from "react";

export type Theme = "system" | "light" | "dark";
const KEY = "zuno.theme";
const ORDER: Theme[] = ["system", "light", "dark"];
const listeners = new Set<() => void>();

export function getTheme(): Theme {
  const stored = localStorage.getItem(KEY);
  return stored === "light" || stored === "dark" ? stored : "system";
}

export function setTheme(theme: Theme) {
  if (theme === "system") {
    localStorage.removeItem(KEY);
    delete document.documentElement.dataset.theme;
  } else {
    localStorage.setItem(KEY, theme);
    document.documentElement.dataset.theme = theme;
  }
  listeners.forEach((l) => l());
}

/** System, then light, then dark, then back to system. */
export function nextTheme(theme: Theme): Theme {
  return ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length];
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    getTheme,
  );
}
