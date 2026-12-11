export const pageLoaders = {
  library: () => import("../pages/LibraryPage.tsx"),
  schedules: () => import("../pages/SchedulesPage.tsx"),
  evidence: () => import("../pages/EvidencePage.tsx"),
  plugins: () => import("../pages/PluginsPage.tsx"),
  connections: () => import("../pages/ConnectionsPage.tsx"),
  settings: () => import("../pages/SettingsPage.tsx"),
  onboarding: () => import("../pages/OnboardingPage.tsx")
} as const;

const PATH_LOADERS: Record<string, () => Promise<unknown>> = {
  "/library": pageLoaders.library,
  "/schedules": pageLoaders.schedules,
  "/evidence": pageLoaders.evidence,
  "/plugins": pageLoaders.plugins,
  "/connections": pageLoaders.connections,
  "/settings": pageLoaders.settings,
  "/welcome": pageLoaders.onboarding
};

/** Warm a route chunk on hover/focus so navigation feels instant. */
export function prefetchRoute(path: string): void {
  const loader = PATH_LOADERS[path];
  if (loader) void loader().catch(() => undefined);
}
