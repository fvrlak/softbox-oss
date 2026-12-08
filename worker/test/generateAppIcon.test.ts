// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { scaffoldSqliteStarter } from "../src/sqliteStarter";
import { generateAppIcon } from "../src/generateAppIcon";
import { FeatureConnectionError } from "../src/features/store";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aemkAAAAASUVORK5CYII=",
  "base64",
);
afterEach(() => vi.unstubAllGlobals());
async function fixture() {
  const workspace = await mkdtemp(resolve(tmpdir(), "softbox-image-"));
  const appRoot = await scaffoldSqliteStarter({
    runtimeRoot: process.cwd(),
    workspace,
    slug: "notes",
    name: "Notes",
    appId: "app_imagetest",
  });
  return {
    appRoot,
    clean: () => rm(workspace, { recursive: true, force: true }),
  };
}
it("calls the Images API, keeps starter code intact and reuses the image on seed retry", async () => {
  const { appRoot, clean } = await fixture();
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(
        JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }),
      ),
    );
  vi.stubGlobal("fetch", fetch);
  const apiKey = vi.fn().mockResolvedValue("secret-test-key");
  try {
    const paths = ["src/App.tsx", "server/backend.ts", "softbox.config.json"];
    const before = await Promise.all(
      paths.map((p) => readFile(resolve(appRoot, p), "utf8")),
    );
    const args = { appRoot, name: "Notes", brief: "A gold coin", apiKey };
    await generateAppIcon(args);
    expect(fetch.mock.calls[0][0]).toBe(
      "https://api.openai.com/v1/images/generations",
    );
    const request = fetch.mock.calls[0][1];
    expect(request.headers.Authorization).toBe("Bearer secret-test-key");
    expect(JSON.parse(request.body)).toMatchObject({
      model: "gpt-image-2.5-flare",
      n: 1,
      output_format: "png",
      size: "1024x1024",
    });
    expect(JSON.parse(request.body).prompt).toContain("A gold coin");
    expect(
      await readFile(resolve(appRoot, "src/assets/desktop-icon.png")),
    ).toEqual(png);
    expect(
      JSON.parse(await readFile(resolve(appRoot, paths[2]), "utf8")),
    ).toEqual({
      ...JSON.parse(before[2]),
      icon: "src/assets/desktop-icon.png",
    });
    for (let i = 0; i < 2; i++)
      expect(await readFile(resolve(appRoot, paths[i]), "utf8")).toBe(
        before[i],
      );
    // Also recover a crash between the image rename and the config rename.
    await writeFile(resolve(appRoot, paths[2]), before[2]);
    await generateAppIcon(args);
    expect(fetch).toHaveBeenCalledOnce();
    expect(apiKey).toHaveBeenCalledOnce();
    expect(
      JSON.parse(await readFile(resolve(appRoot, paths[2]), "utf8")).icon,
    ).toBe("src/assets/desktop-icon.png");
  } finally {
    await clean();
  }
});
it.each([401, 403, 429, 500, 200])(
  "does not publish invalid/error responses or expose provider secrets: %s",
  async (status) => {
    const { appRoot, clean } = await fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: "secret-test-key",
            data: [
              { b64_json: Buffer.from("not an image").toString("base64") },
            ],
          }),
          { status },
        ),
      ),
    );
    try {
      const before = await readFile(
        resolve(appRoot, "softbox.config.json"),
        "utf8",
      );
      await expect(
        generateAppIcon({
          appRoot,
          name: "Notes",
          brief: "coin",
          apiKey: async () => "secret-test-key",
        }),
      ).rejects.toThrow(status === 200 ? "invalid PNG" : `(${status})`);
      expect(
        await readFile(resolve(appRoot, "softbox.config.json"), "utf8"),
      ).toBe(before);
      await expect(
        readFile(resolve(appRoot, "src/assets/desktop-icon.png")),
      ).rejects.toThrow();
    } finally {
      await clean();
    }
  },
);

it("keeps the default icon and allows creation when Images is not connected", async () => {
  const { appRoot, clean } = await fixture();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  try {
    const configPath = resolve(appRoot, "softbox.config.json");
    const before = await readFile(configPath, "utf8");
    await expect(
      generateAppIcon({
        appRoot,
        name: "Snake",
        brief: "A green snake",
        apiKey: async () => {
          throw new FeatureConnectionError(
            "Connect images in Feature connections on this machine.",
          );
        },
      }),
    ).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(await readFile(configPath, "utf8")).toBe(before);
    await expect(
      readFile(resolve(appRoot, "src/assets/desktop-icon.png")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await clean();
  }
});
