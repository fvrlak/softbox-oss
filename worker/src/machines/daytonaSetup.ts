import {
  Daytona,
  DaytonaNotFoundError,
  Image,
  type Sandbox,
} from "@daytona/sdk";
import { createHash } from "node:crypto";

export const setupRoot = "/opt/softbox-install";
export const runnerContainer = `softbox-runner-${createHash("sha256").update("/var/lib/softbox").digest("hex").slice(0, 12)}`;
const boot = `#!/bin/sh
set -eu
runtime_dir=$(mktemp -d /run/softbox-docker.XXXXXX)
exec /usr/local/bin/softbox-dockerd-binary --host=unix:///var/run/docker.sock --exec-root="$runtime_dir" --pidfile="$runtime_dir/docker.pid"
`;
export function bootstrapImage() {
  return Image.base(
    "docker:28.3.3-dind@sha256:a56b3bdde89315ed2cc0e4906e582b5033d93bf20d9cb9510c2cdd4e7f7690b1",
  ).runCommands(
    "apk add --no-cache python3 util-linux",
    "mv /usr/local/bin/dockerd /usr/local/bin/softbox-dockerd-binary",
    `printf '%s' '${Buffer.from(boot).toString("base64")}' | base64 -d > /usr/local/bin/dockerd`,
    "chmod 755 /usr/local/bin/dockerd",
  );
}
export async function createSetupSandbox(client: Daytona, name: string) {
  try {
    const existing = await client.get(name);
    if (existing.labels?.["softbox-setup"] !== name)
      throw new Error("Sandbox identity mismatch");
    return existing;
  } catch (error) {
    if (!(error instanceof DaytonaNotFoundError)) throw error;
  }
  let snapshot;
  try {
    snapshot = await client.snapshot.get(name);
  } catch (error) {
    if (!(error instanceof DaytonaNotFoundError)) throw error;
    snapshot = await client.snapshot.create(
      {
        name,
        image: bootstrapImage(),
        resources: { cpu: 2, memory: 4, disk: 8 },
        entrypoint: ["dockerd"],
      },
      { timeout: 120 },
    );
  }
  return await client.create(
    {
      name,
      snapshot: snapshot.name,
      user: "root",
      public: false,
      autoStopInterval: 15,
      autoDeleteInterval: -1,
      labels: { "softbox-setup": name },
    },
    { timeout: 90 },
  );
}
export async function command(sandbox: Sandbox, cmd: string) {
  const result = await sandbox.process.executeCommand(
    cmd,
    undefined,
    undefined,
    30,
  );
  if (result.exitCode !== 0) throw new Error("Machine setup command failed");
  return result.result.trim();
}
export function machineJson(output: string) {
  // Daytona's execution result can combine stderr with stdout. Node's SQLite
  // warning precedes the CLI's single JSON record on a fresh runner.
  const records = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line === "null" || line.startsWith("{"));
  if (records.length !== 1) throw new Error("Invalid machine response");
  return JSON.parse(records[0]);
}
export function verifyPackage(bytes: Buffer, sha256: string) {
  if (
    !/^[a-f0-9]{64}$/.test(sha256) ||
    bytes.length > 8 * 1024 * 1024 ||
    createHash("sha256").update(bytes).digest("hex") !== sha256
  )
    throw new Error("Runner package verification failed");
}
export async function fetchRunnerPackage(environment: string, request = fetch) {
  const origin =
    environment === "staging"
      ? "https://staging.softbox.ai"
      : environment === "production"
        ? "https://app.softbox.ai"
        : null;
  if (!origin) throw new Error("Hosted environment required");
  const options = {
    redirect: "error" as const,
    signal: AbortSignal.timeout(30000),
  };
  const response = await request(`${origin}/runner/package.json`, options);
  if (!response.ok) throw new Error("Runner release is unavailable");
  const manifest = await response.json();
  if (
    manifest.format !== 1 ||
    !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
    manifest.file !== `${manifest.sha256}.tgz`
  )
    throw new Error("Invalid runner release");
  const archive = await request(`${origin}/runner/${manifest.file}`, options);
  if (
    !archive.ok ||
    Number(archive.headers.get("content-length")) > 8 * 1024 * 1024
  )
    throw new Error("Runner release is unavailable");
  const bytes = Buffer.from(await archive.arrayBuffer());
  verifyPackage(bytes, manifest.sha256);
  return { bytes, sha256: manifest.sha256 as string };
}
