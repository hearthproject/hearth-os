export const pageLoaders = {
  library: () => import("../pages/LibraryPage.tsx"),
  memory: () => import("../pages/MemoryPage.tsx"),
  schedules: () => import("../pages/SchedulesPage.tsx"),
  evidence: () => import("../pages/EvidencePage.tsx"),
  observability: () => import("../pages/ObservabilityPage.tsx"),
  connections: () => import("../pages/ConnectionsPage.tsx"),
  settings: () => import("../pages/SettingsPage.tsx"),
  onboarding: () => import("../pages/OnboardingPage.tsx")
} as const;

const PATH_LOADERS: Record<string, () => Promise<unknown>> = {
  "/library": pageLoaders.library,
  "/memory": pageLoaders.memory,
  "/schedules": pageLoaders.schedules,
  "/evidence": pageLoaders.evidence,
  "/observability": pageLoaders.observability,
  "/connections": pageLoaders.connections,
  "/settings": pageLoaders.settings,
  "/welcome": pageLoaders.onboarding
};

/** Warm a route chunk on hover/focus so navigation feels instant. */
export function prefetchRoute(path: string): void {
  const loader = PATH_LOADERS[path];
  if (loader) void loader().catch(() => undefined);
}
