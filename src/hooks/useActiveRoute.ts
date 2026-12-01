// rtmo-mobile/src/hooks/useActiveRoute.ts
import { useSegments } from "expo-router";

/**
 * Returns the deepest route segment inside the (app) group,
 * e.g. "dashboard", "ticket-detail", etc.
 */
export function useActiveRoute(): string | null {
  const segments = useSegments();
  // segments looks like ["(app)", "dashboard"] or ["(app)", "ticket-detail"]
  const appIdx = segments.indexOf("(app)");
  if (appIdx === -1) return null;
  return segments[appIdx + 1] ?? null;
}