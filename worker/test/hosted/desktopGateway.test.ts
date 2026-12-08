import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, get, type Server } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDesktopGateway } from "../../src/hosted/desktopGateway";
import { liveManifestSchema } from "../../src/shared/manifest";
const servers: Server[] = [];
const dirs: string[] = [];
async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as { port: number }).port;
}
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
async function setup(createApp?: (input: unknown) => Promise<unknown>) {
  const dir = await mkdtemp(join(tmpdir(), "softbox-gateway-"));
  dirs.push(dir);
  await writeFile(join(dir, "index.html"), "<main>Softbox desktop</main>");
  const upstream = await listen(
    createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.setHeader(
        "Set-Cookie",
        "softbox_demo=session; HttpOnly; SameSite=Strict; Path=/",
      );
      res.end(
        JSON.stringify({
          path: req.url,
          origin: req.headers.origin,
          cookie: req.headers.cookie,
          authorization: req.headers.authorization,
        }),
      );
    }),
  );
  const port = await listen(
    createDesktopGateway({
      staticDir: dir,
      storagePort: upstream,
      bucket: "softbox-artifacts",
      createApp,
    }),
  );
  return { url: `http://127.0.0.1:${port}`, upstream };
}
describe("Development desktop gateway", () => {

  it("refuses hosted startup so development routes cannot bypass machine grants", () => {
    vi.stubEnv("SOFTBOX_ENVIRONMENT", "production");
    expect(() => createDesktopGateway({ staticDir: "/unused", storagePort: 1, bucket: "test" }))
      .toThrow("portable runner gateway");
  });
  it("rejects untrusted host headers on the development gateway", async () => {
    const port = await listen(createDesktopGateway({ staticDir: "/unused", storagePort: 1, bucket: "test", allowedHosts: ["localhost:4173"] }));
    const status = (host: string) => new Promise<number | undefined>((done, reject) => {
      get({ host: "127.0.0.1", port, path: "/healthz", headers: { Host: host } }, response => {
        response.resume();
        done(response.statusCode);
      }).on("error", reject);
    });
    expect(await status("attacker.example")).toBe(403);
    expect(await status("localhost:4173")).toBe(200);
  });
  it("logs request outcomes without paths, tokens, headers or bodies", async () => {
    const log = vi.fn();
    const port = await listen(createDesktopGateway({ staticDir: "/unused", storagePort: 1, bucket: "test", log }));
    const response = await fetch(`http://127.0.0.1:${port}/artifacts/private-name?token=private-token`, { headers: { Authorization: "Bearer wrong-secret", "Sec-Fetch-Site": "cross-site" } });
    expect(response.status).toBe(403);
    expect(log).toHaveBeenCalledWith({ method: "GET", route: "artifact", status: 403, durationMs: expect.any(Number) });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|secret/);
  });


  it("allows navigation from the entry page while blocking cross-site API reads", async () => {
    const { url } = await setup();
    const headers = {
      "Sec-Fetch-Site": "cross-site",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "document",
    };
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get(url, { headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on("error", reject);
    });
    expect(status).toBe(200);
    expect(
      (await fetch(url + "/api/codex-desktop/session", { headers })).status,
    ).toBe(403);
  });

  it("accepts a bounded same-origin creation request and rejects cross-origin writes", async () => {
    const created: unknown[] = [];
    const { url } = await setup(async (input) => {
      created.push(input);
      return { ok: true, appId: "app_test" };
    });
    const result = await fetch(url + "/__softbox/create-app", {
      method: "POST",
      headers: { Origin: url, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Notes", description: "Save notes" }),
    });
    expect(result.status).toBe(200);
    expect(created).toEqual([{ name: "Notes", description: "Save notes" }]);
    const denied = await fetch(url + "/__softbox/create-app", {
      method: "POST",
      headers: {
        Origin: "https://attacker.example",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(denied.status).toBe(403);
    expect(created).toHaveLength(1);
  });

  it("serves the built desktop and excludes local management and filesystem routes", async () => {
    const { url } = await setup();
    expect(await (await fetch(url)).text()).toContain("Softbox desktop");
    for (const path of [
      "/__softbox/apps/uninstall",
      "/.env.local",
      "/api/unknown",
      "/%2e%2e%2fsecret",
    ])
      expect((await fetch(url + path)).status).toBe(404);
  });


  it("rejects cross-origin writes and only allows artifact reads", async () => {
    const { url } = await setup();
    expect(
      (
        await fetch(url + "/api/codex-desktop/codex/action", {
          method: "POST",
          headers: { Origin: "https://attacker.example" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(url + "/artifacts/a.js", {
          method: "PUT",
          headers: { Origin: url },
        })
      ).status,
    ).toBe(405);
    const result = (await (
      await fetch(url + "/artifacts/apps/a/v1/entry.js?t=1")
    ).json()) as { path: string };
    expect(result.path).toBe("/softbox-artifacts/apps/a/v1/entry.js?t=1");
  });
  it("accepts portable artifact manifests but rejects traversal and arbitrary relative URLs", () => {
    const manifest = {
      version: 1,
      entryUrl: "/artifacts/apps/a/v1/entry.js",
      cssUrls: [],
      chunkBaseUrl: "/artifacts/apps/a/shared/",
      createdAt: 1,
      appId: "a",
      stateSchemaVersion: 1,
      stateJson: "{}",
    };
    expect(liveManifestSchema.safeParse(manifest).success).toBe(true);
    for (const entryUrl of [
      "/artifacts/../secret",
      "//attacker.example/a.js",
      "/api/private",
      "relative.js",
    ])
      expect(
        liveManifestSchema.safeParse({ ...manifest, entryUrl }).success,
      ).toBe(false);
  });
});
