import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "dotenv";

export type EnvironmentName = "staging" | "production";
export type DeploymentEnvironment = {
  sandboxId: string;
  convexUrl: string;
  domain: string;
  vercelProjectId?: string;
  workosClientId?: string;
};
export type EnvironmentRegistry = Record<
  EnvironmentName,
  DeploymentEnvironment
>;

export function environmentArgument(args: string[]): EnvironmentName {
  const values = args.filter((arg) => arg !== "--");
  if (values.length !== 1 || !["staging", "production"].includes(values[0]))
    throw new Error("Select exactly one environment: staging or production.");
  return values[0] as EnvironmentName;
}

export function validateRegistry(input: unknown): EnvironmentRegistry {
  const registry = input as EnvironmentRegistry;
  for (const name of ["staging", "production"] as const) {
    const entry = registry?.[name];
    if (!entry || !/^[a-zA-Z0-9_-]+$/.test(entry.sandboxId ?? ""))
      throw new Error(`${name}: a fixed sandboxId is required.`);
    let url: URL;
    try {
      url = new URL(entry.convexUrl);
    } catch {
      throw new Error(`${name}: a valid Convex URL is required.`);
    }
    if (
      url.protocol !== "https:" ||
      url.origin !== entry.convexUrl ||
      !/^[a-z0-9-]+\.convex\.cloud$/.test(url.hostname)
    )
      throw new Error(
        `${name}: use the canonical https://<deployment>.convex.cloud URL without a trailing slash.`,
      );
    if (
      entry.domain !==
      (name === "staging" ? "staging.softbox.ai" : "app.softbox.ai")
    )
      throw new Error(`${name}: unexpected domain.`);
  }
  for (const field of [
    "sandboxId",
    "convexUrl",
    "workosClientId",
  ] as const) {
    if (
      registry.staging[field] &&
      registry.staging[field] === registry.production[field]
    )
      throw new Error(
        `Staging and production must have different ${field} values.`,
      );
  }
  return registry;
}

export function readRegistry(root = process.cwd()): EnvironmentRegistry {
  const path = resolve(root, ".softbox/environments.json");
  try {
    return validateRegistry(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(
        "Missing .softbox/environments.json; configure both environments explicitly. Legacy sandbox state is not used.",
      );
    throw error;
  }
}

// Local UI development must not inherit this checkout's hosted database.
// The checked-in registry protects fresh clones without operator credentials too.
export function readDevelopmentRegistry(root = process.cwd()): EnvironmentRegistry {
  if (existsSync(resolve(root, ".softbox/environments.json"))) return readRegistry(root);
  return validateRegistry(JSON.parse(readFileSync(
    resolve(root, "hosted/daytona/release-environments.json"), "utf8",
  )));
}

export function assertLocalShellEnvironment(
  env: Record<string, string | undefined>,
  registry: EnvironmentRegistry,
) {
  if (env.VITE_WORKOS_AUTH === "1" || env.VITE_DAYTONA_DESKTOP === "1")
    throw new Error("Use the hosted domain for WorkOS and Daytona. Local development runs only the shell.");
  const value = env.VITE_CONVEX_URL?.trim();
  if (!value) return; // The shell renders its configuration help without a backend.
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("VITE_CONVEX_URL must be a valid development URL."); }
  if (Object.values(registry).some(target => target.convexUrl === url.origin))
    throw new Error("A local shell must use a development Convex deployment, not staging or production.");
  if (url.username || url.password || value !== url.origin ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))))
    throw new Error("Use a canonical HTTPS Convex URL or a loopback development URL, without a trailing slash.");
}

export function loadDeployment(name: EnvironmentName, root = process.cwd()) {
  const registry = readRegistry(root);
  let file: Record<string, string> = {};
  try {
    file = parse(readFileSync(resolve(root, `.env.${name}`)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  // Only explicitly namespaced process variables may override the selected file.
  const prefix = `SOFTBOX_${name.toUpperCase()}_`;
  const secrets = { ...file };
  for (const [key, value] of Object.entries(process.env))
    if (key.startsWith(prefix) && value !== undefined)
      secrets[key.slice(prefix.length)] = value;
  if (!secrets.DAYTONA_API_KEY)
    throw new Error(
      `${name}: DAYTONA_API_KEY is required in .env.${name} or ${prefix}DAYTONA_API_KEY.`,
    );
  return { name, ...registry[name], secrets };
}

export function assertWorkerEnvironment(
  env: Record<string, string | undefined>,
  registry?: EnvironmentRegistry,
) {
  const name = env.SOFTBOX_ENVIRONMENT;
  if (name && name !== "staging" && name !== "production")
    throw new Error("Invalid SOFTBOX_ENVIRONMENT.");
  if (env.VITE_CONVEX_URL && env.CONVEX_URL !== env.VITE_CONVEX_URL)
    throw new Error("Shell and worker Convex URLs must match.");
  if (name && !env.SOFTBOX_RUNNER_CONFIG)
    throw new Error("Hosted workers must use a paired portable runner.");
  if (registry) {
    if (name === "staging" || name === "production") {
      if (env.CONVEX_URL !== registry[name].convexUrl)
        throw new Error("Worker Convex URL does not match the selected environment.");
    } else if (Object.values(registry).some(target =>
      env.CONVEX_URL?.replace(/\/+$/, "") === target.convexUrl)) {
      throw new Error("A local worker must not connect to a hosted Convex deployment.");
    }
  }
}

export function redactLogs(value: string, secrets: Record<string, string>) {
  let output = value;
  for (const secret of Object.values(secrets)
    .filter((item) => item.length >= 8)
    .sort((a, b) => b.length - a.length))
    output = output.split(secret).join("[REDACTED]");
  return output
    .replace(/https?:\/\/[^\s"'<>]+\?[^\s"'<>]+/g, "[REDACTED URL]")
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[REDACTED]@")
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "[REDACTED AUTH]")
    .replace(/\bsk-[A-Za-z0-9_-]+/g, "[REDACTED KEY]")
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
      "[REDACTED JWT]",
    )
    .replace(
      /([\w-]*(?:key|token|secret|password|authorization|cookie)[\w-]*["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,}]+)/gi,
      "$1[REDACTED]",
    );
}
