import { createServer, request as httpRequest, type Server } from "node:http";
import { connect } from "node:net";
import { hostAllowed } from "@hearth/agent-runtime";

export interface EgressProxy {
  /** Proxy URL to inject as HTTP(S)_PROXY inside the sandbox. */
  url: string;
  allowedHosts: readonly string[];
  close(): Promise<void>;
}

const proxies = new Map<string, Promise<EgressProxy>>();

/**
 * One allowlist proxy per distinct host list, kept for the server lifetime.
 * The sandbox can only reach the loopback proxy; the proxy refuses CONNECT
 * tunnels and absolute-URL requests for hosts outside the task allowlist.
 */
export async function egressProxyForHosts(hosts: readonly string[]): Promise<EgressProxy> {
  const key = [...new Set(hosts.map((host) => host.trim().toLowerCase()).filter(Boolean))].sort().join(",");
  if (!key) throw new Error("egress proxy 需要至少一个允许的主机");
  let existing = proxies.get(key);
  if (!existing) {
    existing = startProxy(key.split(","));
    proxies.set(key, existing);
  }
  return existing;
}

async function startProxy(allowedHosts: string[]): Promise<EgressProxy> {
  const server = createServer((request, response) => {
    const target = absoluteTarget(request.url);
    if (!target || !hostAllowed(target.hostname, allowedHosts)) {
      response.writeHead(403, { "content-type": "text/plain" });
      response.end("egress denied\n");
      return;
    }
    const headers = { ...request.headers };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = httpRequest(
      {
        host: target.hostname,
        port: Number(target.port || 80),
        method: request.method,
        path: `${target.pathname}${target.search}`,
        headers
      },
      (upstreamResponse) => {
        response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
        upstreamResponse.pipe(response);
      }
    );
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502, { "content-type": "text/plain" });
      response.end("egress upstream failed\n");
    });
    request.pipe(upstream);
  });

  server.on("connect", (request, clientSocket, head) => {
    const target = connectTarget(request.url);
    if (!target || !hostAllowed(target.hostname, allowedHosts)) {
      clientSocket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    const upstream = connect({ host: target.hostname, port: target.port });
    upstream.on("connect", () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => {
      clientSocket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      clientSocket.destroy();
    });
    clientSocket.on("error", () => upstream.destroy());
  });

  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    else socket.destroy();
  });

  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    allowedHosts,
    close: () => closeServer(server)
  };
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      const address = server.address();
      if (!address || typeof address === "string") reject(new Error("egress proxy 监听失败"));
      else resolve(address.port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function absoluteTarget(rawUrl: string | undefined): URL | null {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    return url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function connectTarget(rawUrl: string | undefined): { hostname: string; port: number } | null {
  if (!rawUrl) return null;
  const match = /^([^:]+):(\d+)$/.exec(rawUrl);
  if (!match) return null;
  const hostname = match[1];
  if (!hostname) return null;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { hostname, port };
}
