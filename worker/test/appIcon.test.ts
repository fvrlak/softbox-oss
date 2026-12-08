// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildAppIconArtifact, ensureStarterAppIcon } from "../src/appIcon";
import { readLiveAppFiles } from "../src/filesystem";

let projectRoot: string;
let appRoot: string;
const appId = "app_12345678";
beforeEach(async () => {
  vi.stubEnv("SOFTBOX_WORKSPACE_ROOT", "");
  projectRoot = await mkdtemp(join(tmpdir(), "softbox-icon-"));
  appRoot = join(projectRoot, "apps", "notes");
  await mkdir(join(appRoot, "src", "assets"), { recursive: true });
  await writeFile(
    join(appRoot, "softbox.config.json"),
    JSON.stringify({
      appId,
      name: "Notes",
      slug: "notes",
      runtime: "react-vite",
    }),
  );
});
afterEach(async () => {
  await rm(projectRoot, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
const buildIcon = () =>
  buildAppIconArtifact({
    appId,
    projectRoot,
    publicDevelopmentUrl: "/artifacts",
  });

it("creates a registered starter icon, captures its source, and packages it for upload", async () => {
  await ensureStarterAppIcon(appRoot, appId);
  const config = JSON.parse(
    await readFile(join(appRoot, "softbox.config.json"), "utf8"),
  );
  expect(config).toMatchObject({ appId, icon: "src/assets/desktop-icon.svg" });
  const icon = await buildIcon();
  expect(icon?.artifact.contentType).toBe("image/svg+xml");
  expect(icon?.publicPath).toBe(`/artifacts/${icon?.artifact.key}`);
  expect(icon?.artifact.key).toMatch(
    /^apps\/app_12345678\/icon\/desktop-icon-[a-f0-9]{12}\.svg$/,
  );
  expect(await readLiveAppFiles(appRoot)).toContainEqual({
    path: config.icon,
    content: Buffer.from(icon!.artifact.body).toString("utf8"),
  });
});

it("preserves a customized icon and gives changed content a new immutable URL", async () => {
  await ensureStarterAppIcon(appRoot, appId);
  const starter = await buildIcon();
  const customized =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72"><circle cx="36" cy="36" r="30" fill="blue"/></svg>';
  await writeFile(join(appRoot, "src/assets/desktop-icon.svg"), customized);
  await ensureStarterAppIcon(appRoot, appId);
  const candidate = await buildIcon();
  expect(Buffer.from(candidate!.artifact.body).toString()).toBe(customized);
  expect(candidate?.publicPath).not.toBe(starter?.publicPath);
  expect((await buildIcon())?.publicPath).toBe(candidate?.publicPath);
});

it("preserves and uploads a preconfigured PNG icon", async () => {
  const configPath = join(appRoot, "softbox.config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  await writeFile(
    configPath,
    JSON.stringify({ ...config, icon: "src/assets/custom.png" }),
  );
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(join(appRoot, "src/assets/custom.png"), png);
  await ensureStarterAppIcon(appRoot, appId);
  const icon = await buildIcon();
  expect(icon?.artifact.contentType).toBe("image/png");
  expect(icon?.artifact.body).toEqual(png);
});

it("fails the build for a missing configured icon instead of silently clearing the desktop icon", async () => {
  await ensureStarterAppIcon(appRoot, appId);
  await rm(join(appRoot, "src/assets/desktop-icon.svg"));
  await expect(buildIcon()).rejects.toThrow("is missing");
});

it("allows older apps without configured icons to keep building", async () => {
  expect(await buildIcon()).toBeNull();
});
