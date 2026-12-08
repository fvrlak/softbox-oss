import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { appIconArtifactKey, contentTypeFor } from "./artifacts";
import type { ArtifactFile } from "./build";
import { getWrappedApp, softboxConfigFileName } from "./templates";

const starterIconPath = "src/assets/desktop-icon.svg";

/** Give new apps a local icon before seed; the app-building agent customizes it. */
export async function ensureStarterAppIcon(
  appRoot: string,
  appId: string,
): Promise<void> {
  const configPath = resolve(appRoot, softboxConfigFileName);
  const config = JSON.parse(await readFile(configPath, "utf8"));
  if (config.icon?.trim()) return;

  const hue = createHash("sha256").update(appId).digest().readUInt16BE(0) % 360;
  const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <defs><linearGradient id="background" x2="1" y2="1">
    <stop stop-color="hsl(${hue}, 75%, 60%)"/>
    <stop offset="1" stop-color="hsl(${(hue + 35) % 360}, 65%, 32%)"/>
  </linearGradient></defs>
  <rect x="6" y="6" width="116" height="116" rx="28" fill="url(#background)"/>
  <g fill="white">
    <rect x="32" y="32" width="27" height="27" rx="8"/>
    <rect x="69" y="32" width="27" height="27" rx="8" opacity=".75"/>
    <rect x="32" y="69" width="27" height="27" rx="8" opacity=".75"/>
    <rect x="69" y="69" width="27" height="27" rx="8"/>
  </g>
</svg>
`;
  const iconPath = resolve(appRoot, starterIconPath);
  await mkdir(dirname(iconPath), { recursive: true });
  try {
    await writeFile(iconPath, icon, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  await writeFile(
    configPath,
    `${JSON.stringify({ ...config, icon: starterIconPath }, null, 2)}\n`,
  );
}

export async function buildAppIconArtifact(args: {
  appId: string;
  projectRoot: string;
  publicDevelopmentUrl: string;
}): Promise<{ artifact: ArtifactFile; publicPath: string } | null> {
  const app = getWrappedApp(args.projectRoot, args.appId);
  if (!app.iconPath) {
    const config = JSON.parse(await readFile(app.configPath, "utf8"));
    if (config.icon?.trim())
      throw new Error(`Desktop icon '${config.icon}' is missing.`);
    return null;
  }

  const extension = extname(app.iconPath).toLowerCase();
  const body = await readFile(app.iconPath);
  const digest = createHash("sha256").update(body).digest("hex").slice(0, 12);
  const fileName = `desktop-icon-${digest}${extension || ".png"}`;
  const key = appIconArtifactKey(args.appId, fileName);
  return {
    artifact: { key, body, contentType: contentTypeFor(fileName) },
    publicPath: `${args.publicDevelopmentUrl}/${key}`,
  };
}
