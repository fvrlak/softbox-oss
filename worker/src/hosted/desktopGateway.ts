import { backendRoute } from "../shared/backendRoute";
import type { BackendLifecycle } from "../appBackend/lifecycle";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import { readFile, stat, readdir } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
};

// Development-only gateway. Hosted machines use the scoped runner gateway.
export function createDesktopGateway(options: {
  backends?: BackendLifecycle;
  staticDir: string;
  storagePort: number;
  bucket: string;
  allowedHosts?: string[];
  systemStatus?: () => Promise<unknown>;
  log?: (entry: {
    method: string;
    route: string;
    status: number;
    durationMs: number;
  }) => void;
  createApp?: (input: unknown) => Promise<unknown>;
}) {
  if (process.env.SOFTBOX_ENVIRONMENT)
    throw new Error("Hosted machines must use the portable runner gateway.");
  return createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    const fail = (status: number, message: string) => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ error: message }));
    };
    if (options.allowedHosts && !options.allowedHosts.includes(req.headers.host ?? "")) {
      fail(403, "Invalid development host.");
      return;
    }
    const path = (req.url ?? "/").split("?")[0];
    const started = Date.now();
    // Never log headers, bodies, query strings or arbitrary user-controlled paths.
    const route = path === "/healthz" ? "health"
      : path.startsWith("/artifacts/") ? "artifact"
      : path.startsWith("/api/") ? "api" : "desktop";
    res.once("finish", () => {
      if (route !== "health" || res.statusCode >= 400) {
        try {
          options.log?.({ method: req.method ?? "UNKNOWN", route,
            status: res.statusCode, durationMs: Date.now() - started });
        } catch { /* Diagnostics must not fail a request. */ }
      }
    });
    const origin = req.headers.origin;
    const forwardedHost = req.headers["x-forwarded-host"];
    const host =
      typeof forwardedHost === "string"
        ? forwardedHost.split(",")[0].trim()
        : req.headers.host;
    const desktopNavigation =
      path === "/" &&
      req.method === "GET" &&
      req.headers["sec-fetch-mode"] === "navigate" &&
      req.headers["sec-fetch-dest"] === "document";
    if (
      (req.headers["sec-fetch-site"] === "cross-site" && !desktopNavigation) ||
      (origin && origin !== `https://${host}` && origin !== `http://${host}`) ||
      (!origin && req.method !== "GET" && req.method !== "HEAD")
    ) {
      fail(403, "Invalid request origin.");
      return;
    }
    const proxy = (port: number, targetPath: string) => {
      const headers: IncomingHttpHeaders = {
        ...req.headers,
        host: `127.0.0.1:${port}`,
      };
      delete headers.authorization;
      delete headers["x-daytona-preview-token"];
      const upstream = request(
        {
          host: "127.0.0.1",
          port,
          path: targetPath,
          method: req.method,
          headers,
        },
        (response) => {
          const resultHeaders = { ...response.headers };
          res.writeHead(response.statusCode ?? 502, resultHeaders);
          response.pipe(res);
        },
      );
      upstream.setTimeout(240_000, () =>
        upstream.destroy(new Error("Upstream timeout")),
      );
      upstream.on("error", () => {
        if (!res.headersSent)
          fail(502, "Service is starting. Try again shortly.");
        else res.destroy();
      });
      req.on("aborted", () => upstream.destroy());
      req.pipe(upstream);
    };
    const appRoute = backendRoute(path);
    if (appRoute && options.backends) {
      if ((req.url ?? "").includes("?") || !["GET", "POST"].includes(req.method ?? "") || (appRoute.action === "promote" && req.method !== "POST")) { fail(400, "Invalid app request."); return; }
      const timer = setTimeout(() => req.destroy(), 20000);
      try {
        let body: string | undefined;
        if (req.method === "POST") {
          if (req.headers["content-type"]?.split(";")[0] !== "application/json") { fail(415, "Expected JSON."); return; }
          body = "";
          for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 12000) { fail(413, "Request too large."); return; } }
          JSON.parse(body);
        }
        const result = appRoute.action === "promote"
          ? (await options.backends.promote(appRoute.appId, appRoute.versionId, JSON.parse(body ?? "{}").mode === "manual" ? "manual" : "automatic"), { status: 200, body: '{"ok":true}' })
          : await options.backends.request(appRoute.appId, appRoute.versionId, appRoute.mode, req.method!, appRoute.path, body);
        res.writeHead(result.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(result.body);
      } catch (error) {
        fail(409, error instanceof Error ? error.message : "App backend unavailable; retry or recover the pending promotion.");
      } finally { clearTimeout(timer); }
      return;
    }
    if (
      path === "/__softbox/create-app" &&
      req.method === "POST" &&
      options.createApp
    ) {
      try {
        if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
          fail(415, "Expected JSON.");
          return;
        }
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 24_000) {
            fail(413, "Request too large.");
            return;
          }
        }
        const result = await options.createApp(JSON.parse(body));
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(result));
      } catch (error) {
        fail(
          409,
          error instanceof Error ? error.message : "App creation failed.",
        );
      }
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      fail(405, "Method not allowed.");
      return;
    }
    if (path === "/__softbox/system" && options.systemStatus) {
      try {
        const status = await options.systemStatus();
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(status));
      } catch { fail(503, "System information is temporarily unavailable."); }
      return;
    }
    if (path === "/healthz") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ ok: true, commit: process.env.SOFTBOX_RELEASE_SHA ?? null }));
      return;
    }
    if (path.startsWith("/artifacts/")) {
      // Public URLs are relative so signed preview links can rotate without rebuilding apps.
      proxy(
        options.storagePort,
        `/${options.bucket}/${(req.url ?? "").slice("/artifacts/".length)}`,
      );
      return;
    }
    if (path === "/__softbox/apps/unwrapped") {
      try {
        const appsRoot = resolve(options.staticDir, "../apps");
        const apps = [];
        for (const entry of await readdir(appsRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
          const exists = async (name: string) =>
            Boolean(
              await stat(resolve(appsRoot, entry.name, name)).catch(() => null),
            );
          if (
            !(await exists("softbox.config.json")) &&
            ((await exists("package.json")) || (await exists("src")))
          )
            apps.push({
              appId: entry.name,
              relativePath: `apps/${entry.name}`,
            });
        }
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        res.end(
          JSON.stringify({
            ok: true,
            apps: apps.sort((a, b) => a.appId.localeCompare(b.appId)),
          }),
        );
      } catch {
        fail(500, "Could not read the app directory.");
      }
      return;
    }
    if (path.startsWith("/api/") || path.startsWith("/__softbox/")) {
      fail(
        404,
        "This local management action is not available in the hosted desktop.",
      );
      return;
    }
    try {
      const root = resolve(options.staticDir);
      const file = resolve(
        root,
        `.${decodeURIComponent(path === "/" ? "/index.html" : path)}`,
      );
      if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) {
        fail(404, "Not found.");
        return;
      }
      res.setHeader(
        "Content-Type",
        types[extname(file)] ?? "application/octet-stream",
      );
      res.setHeader("Cache-Control", "no-cache");
      res.end(req.method === "HEAD" ? undefined : await readFile(file));
    } catch {
      fail(404, "Not found.");
    }
  });
}
