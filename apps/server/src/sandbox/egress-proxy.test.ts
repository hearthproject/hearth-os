import { createServer, request as httpRequest } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { egressProxyForHosts, type EgressProxy } from "./egress-proxy.ts";

const proxies: EgressProxy[] = [];
const upstreams: ReturnType<typeof createServer>[] = [];

async function upstream(): Promise<number> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("ok");
  });
  upstreams.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("listen failed");
  return address.port;
}

function proxyGet(proxyUrl: string, target: string): Promise<{ status: number; body: string }> {
  const parsed = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: parsed.hostname,
        port: Number(parsed.port),
        method: "GET",
        path: target,
        headers: { host: new URL(target).host }
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      }
    );
    request.on("error", reject);
    request.end();
  });
}

afterEach(async () => {
  await Promise.all(proxies.splice(0).map((proxy) => proxy.close()));
  await Promise.all(
    upstreams.splice(0).map(
      (server) => new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      })
    )
  );
});

describe("egress proxy", () => {
  it("forwards HTTP for an allowlisted host", async () => {
    const port = await upstream();
    const proxy = await egressProxyForHosts(["127.0.0.1"]);
    proxies.push(proxy);
    const response = await proxyGet(proxy.url, `http://127.0.0.1:${port}/hello`);
    expect(response.status).toBe(200);
    expect(response.body).toBe("ok");
  });

  it("denies a host outside the allowlist", async () => {
    const proxy = await egressProxyForHosts(["example.com"]);
    proxies.push(proxy);
    const response = await proxyGet(proxy.url, "http://127.0.0.1:1/nope");
    expect(response.status).toBe(403);
    expect(response.body).toContain("egress denied");
  });

  it("reuses one proxy per distinct host list", async () => {
    const first = await egressProxyForHosts(["example.com", "api.example.com"]);
    const second = await egressProxyForHosts(["api.example.com", "example.com"]);
    proxies.push(first);
    expect(first).toBe(second);
  });
});
