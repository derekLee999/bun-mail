import { useCallback, useEffect, useState } from "react";
import {
  applyThemePreference,
  loadThemePreference,
  saveThemePreference,
  watchSystemTheme,
  type ThemePreference,
} from "./theme.ts";

/**
 * Owns the appearance preference for the app shell.
 *
 * The listener that follows `prefers-color-scheme` only exists while the user
 * picked "System"; it is removed again on unmount or when an explicit theme
 * is chosen, so no observer keeps running for the rest of the session.
 */
export function useThemePreference() {
  const [preference, setPreference] = useState<ThemePreference>(loadThemePreference);

  useEffect(() => {
    applyThemePreference(preference);
  }, [preference]);

  useEffect(() => {
    if (preference !== "system") return;
    return watchSystemTheme(() => {
      applyThemePreference("system");
    });
  }, [preference]);

  const changeThemePreference = useCallback((next: ThemePreference) => {
    saveThemePreference(next);
    setPreference(next);
  }, []);

  return { themePreference: preference, changeThemePreference };
}