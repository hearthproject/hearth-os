export const pageLoaders = {
  tasks: () => import("../pages/TaskListPage.tsx"),
  taskDetail: () => import("../pages/TaskDetailPage.tsx"),
  library: () => import("../pages/LibraryPage.tsx"),
  memory: () => import("../pages/MemoryPage.tsx"),
  schedules: () => import("../pages/SchedulesPage.tsx"),
  evidence: () => import("../pages/EvidencePage.tsx"),
  connections: () => import("../pages/ConnectionsPage.tsx"),
  settings: () => import("../pages/SettingsPage.tsx"),
  onboarding: () => import("../pages/OnboardingPage.tsx")
} as const;

const PATH_LOADERS: Record<string, () => Promise<unknown>> = {
  "/tasks": pageLoaders.tasks,
  "/library": pageLoaders.library,
  "/memory": pageLoaders.memory,
  "/schedules": pageLoaders.schedules,
  "/evidence": pageLoaders.evidence,
  "/connections": pageLoaders.connections,
  "/settings": pageLoaders.settings,
  "/welcome": pageLoaders.onboarding
};

/** Warm a route chunk on hover/focus so navigation feels instant. */
export function prefetchRoute(path: string): void {
  const loader = PATH_LOADERS[path];
  if (loader) void loader().catch(() => undefined);
}
