import { describe, expect, it, vi } from "vitest";
import type { RouteContributionV1 } from "@hearth/plugin-api";
import type { PluginHost } from "./plugin-host.ts";
import { dispatchPluginRoute, pluginRoutePathMatches } from "./plugin-routes.ts";

function route(id: string, method: "GET" | "POST", path: string): RouteContributionV1 {
  return {
    id,
    method,
    path,
    permissions: [],
    handler: vi.fn(async (request) => ({ body: { path: request.path } }))
  };
}

function host(routes: RouteContributionV1[]): PluginHost {
  return {
    generationId: "generation-1",
    capabilitiesFor: () => ({
      routeEntries: routes.map((contribution) => ({ pluginId: "hearth.maintainer", contribution }))
    })
  } as unknown as PluginHost;
}

describe("dynamic plugin routes", () => {
  it("keeps static matching and passes the concrete request path to the handler", async () => {
    const staticRoute = route("health", "GET", "/health");
    const detailRoute = route("task-detail", "GET", "/tasks/:id");
    const pluginHost = host([staticRoute, detailRoute]);

    await expect(dispatchPluginRoute(pluginHost, {
      pluginId: "hearth.maintainer",
      method: "GET",
      path: "/health"
    })).resolves.toMatchObject({ body: { path: "/health" } });
    await expect(dispatchPluginRoute(pluginHost, {
      pluginId: "hearth.maintainer",
      method: "GET",
      path: "/tasks/CUSTOM-123"
    })).resolves.toMatchObject({ body: { path: "/tasks/CUSTOM-123" } });
  });

  it.each([
    ["/tasks/", false],
    ["/tasks/a/b", false],
    ["/tasks/%2e%2e", false],
    ["/tasks/..", false],
    ["/tasks/a b", false],
    ["/tasks/a%00b", false],
    ["//tasks/a", false],
    ["/tasks/:named", false],
    ["/tasks/valid_id-1.2:3", true]
  ])("matches %s as %s", (path, expected) => {
    expect(pluginRoutePathMatches("/tasks/:id", path)).toBe(expected);
  });

  it("returns null for an unmatched route and rejects ambiguous descriptors", async () => {
    await expect(dispatchPluginRoute(host([]), {
      pluginId: "hearth.maintainer",
      method: "GET",
      path: "/tasks/id-1"
    })).resolves.toBeNull();

    await expect(dispatchPluginRoute(host([
      route("first", "GET", "/tasks/:id"),
      route("second", "GET", "/tasks/:taskId")
    ]), {
      pluginId: "hearth.maintainer",
      method: "GET",
      path: "/tasks/id-1"
    })).rejects.toThrow("PLUGIN_ROUTE_AMBIGUOUS");
  });
});
