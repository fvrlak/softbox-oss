import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { FeatureConnectionError } from "./features/store";

export class IconGenerationError extends Error {}

const iconPath = "src/assets/desktop-icon.png";
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function validPng(bytes: Buffer) {
  return (
    bytes.length > 24 &&
    bytes.length <= 8 * 1024 * 1024 &&
    bytes.subarray(0, 8).equals(pngSignature) &&
    bytes.toString("ascii", 12, 16) === "IHDR"
  );
}

/** Install the image before the first build; completed images survive seed retries. */
export async function generateAppIcon(args: {
  appRoot: string;
  name: string;
  brief: string;
  apiKey: () => Promise<string>;
}) {
  const configPath = resolve(args.appRoot, "softbox.config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const destination = resolve(args.appRoot, iconPath);
  const existing = await readFile(destination).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    },
  );
  if (!existing || !validPng(existing)) {
    const apiKey = await args.apiKey().catch((error) => {
      if (error instanceof FeatureConnectionError) return undefined;
      throw error;
    });
    if (!apiKey) return undefined;
    let response: Response;
    try {
      response = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(150_000),
        body: JSON.stringify({
          model: "gpt-image-2.5-flare",
          prompt: `Create a single desktop app icon for ${JSON.stringify(args.name)}. Icon design brief: ${JSON.stringify(args.brief)}. Use a clear, distinctive composition that remains readable at small sizes. Fill the square canvas. Do not include a device mockup or surrounding interface.`,
          n: 1,
          size: "1024x1024",
          quality: "medium",
          output_format: "png",
        }),
      });
    } catch {
      throw new IconGenerationError(
        "The OpenAI image service could not be reached or timed out. Try creating the app again.",
      );
    }
    if (!response.ok) {
      // Never forward provider bodies or request headers containing credentials.
      const advice =
        response.status === 401
          ? "Check your OpenAI API key in Connections."
          : response.status === 403
            ? "Check that your OpenAI project has access to image generation."
            : response.status === 429
              ? "Check your OpenAI API balance and rate limits, then retry."
              : response.status === 400
                ? "Try a different icon description and check your OpenAI project’s image access."
                : "Try again later.";
      throw new IconGenerationError(
        `OpenAI icon generation failed (${response.status}). ${advice}`,
      );
    }
    const result = (await response.json().catch(() => null)) as {
      data?: { b64_json?: string }[];
    } | null;
    const encoded = result?.data?.[0]?.b64_json;
    if (typeof encoded !== "string" || encoded.length > 12 * 1024 * 1024)
      throw new IconGenerationError(
        "OpenAI did not return a usable icon. Try again.",
      );
    const bytes = Buffer.from(encoded, "base64");
    if (!validPng(bytes))
      throw new IconGenerationError(
        "OpenAI returned an invalid PNG icon. Try again.",
      );
    await writeFile(`${destination}.tmp`, bytes);
    await rename(`${destination}.tmp`, destination);
  }
  if (config.icon !== iconPath) {
    await writeFile(
      `${configPath}.tmp`,
      JSON.stringify({ ...config, icon: iconPath }, null, 2) + "\n",
    );
    await rename(`${configPath}.tmp`, configPath);
  }
  return `data:image/png;base64,${(await readFile(destination)).toString("base64")}`;
}
