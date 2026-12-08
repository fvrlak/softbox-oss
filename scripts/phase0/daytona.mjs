// Disposable feasibility check. Uses only the explicitly selected staging key.
import { Daytona, Image } from "@daytona/sdk";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { loadDeployment, redactLogs } from "../../worker/src/deploymentEnvironment.ts";

const deployment = loadDeployment("staging");
const client = new Daytona({ apiKey: deployment.secrets.DAYTONA_API_KEY,
  apiUrl: deployment.secrets.DAYTONA_API_URL, target: deployment.secrets.DAYTONA_TARGET });
const name = `softbox-phase0-${randomUUID().slice(0, 8)}`;
const snapshot = process.argv[2] ?? "docker";
if (!["docker", "daytona-medium", "daytona-vm-medium"].includes(snapshot)) throw new Error("Select docker, daytona-medium or daytona-vm-medium");
const report = { name, snapshot, startedAt: new Date().toISOString(), checks: {}, cleanup: false };
let sandbox;
let ownedSnapshot;
try {
  await mkdir(".softbox/phase0", { recursive: true, mode: 0o700 });
  if (snapshot === "docker") {
    ownedSnapshot = `${name}-docker`;
    console.log(`Preparing disposable Docker snapshot ${ownedSnapshot}`);
    const prepared = await client.snapshot.create({
      name: ownedSnapshot,
      image: Image.base("docker:28.3.3-dind").runCommands("apk add --no-cache python3 bash coreutils util-linux"),
      resources: { cpu: 2, memory: 4, disk: 10 },
      entrypoint: ["/bin/sh", "-c", "sleep infinity"],
    }, { timeout: 180 });
    report.snapshot = prepared.name;
    report.snapshotImage = prepared.imageName;
  }
  sandbox = await client.create({ name, snapshot: report.snapshot, user: "root",
    public: false, autoStopInterval: 10, autoDeleteInterval: 0,
    labels: { purpose: "softbox-phase0-disposable" } }, { timeout: 90 });
  report.sandboxId = sandbox.id;
  console.log(`Created disposable ${report.snapshot} sandbox ${sandbox.id}`);
  await writeFile(`.softbox/phase0/${name}.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
  if (snapshot === "docker") {
    await sandbox.process.createSession("phase0-docker");
    await sandbox.process.executeSessionCommand("phase0-docker", {
      command: "dockerd --host=unix:///var/run/docker.sock > /tmp/phase0-dockerd.log 2>&1",
      runAsync: true,
    }, 10);
    const ready = await sandbox.process.executeCommand(
      "for attempt in $(seq 1 30); do docker info >/dev/null 2>&1 && exit 0; sleep 1; done; tail -60 /tmp/phase0-dockerd.log; exit 1",
      undefined, undefined, 40);
    if (ready.exitCode !== 0) throw new Error(`Docker daemon could not start: ${ready.result}`);
  }
  const capabilities = await sandbox.process.executeCommand(
    "uname -m; command -v python3; command -v docker; test -S /var/run/docker.sock", undefined, undefined, 20);
  report.capabilities = capabilities.result;
  if (capabilities.exitCode !== 0) throw new Error("Selected snapshot lacks Python, Docker, or a running Docker socket");
  await sandbox.fs.uploadFile(await readFile("scripts/phase0/isolation.py"), "/tmp/isolation.py");
  const result = await sandbox.process.executeCommand(
    "python3 /tmp/isolation.py --provider daytona > /tmp/softbox-phase0-result.json",
    undefined, undefined, 240);
  report.probeExitCode = result.exitCode;
  const output = (await sandbox.fs.downloadFile("/tmp/softbox-phase0-result.json")).toString();
  if (!output.trim()) throw new Error(`Isolation probe produced no report: ${result.result}`);
  report.probe = JSON.parse(output);
  if (result.exitCode !== 0 || !report.probe.passed) throw new Error("Daytona isolation profile failed");
  await sandbox.fs.uploadFile(await readFile("scripts/phase0/egress.py"), "/tmp/egress.py");
  const online = await sandbox.process.executeCommand(
    "python3 /tmp/egress.py --provider daytona > /tmp/softbox-phase0-egress.json",
    undefined, undefined, 120);
  const onlineOutput = (await sandbox.fs.downloadFile("/tmp/softbox-phase0-egress.json")).toString();
  if (!onlineOutput.trim()) throw new Error(`Egress probe produced no report: ${online.result}`);
  report.egress = JSON.parse(onlineOutput);
  if (online.exitCode !== 0 || !report.egress.passed) throw new Error("Daytona egress profile failed");
} catch (error) {
  report.error = redactLogs(error instanceof Error ? error.message : String(error), deployment.secrets);
  process.exitCode = 1;
} finally {
  // Name recovery covers a create timeout after the remote resource was allocated.
  if (!sandbox) sandbox = await client.get(name).catch(() => undefined);
  if (sandbox) {
    try { await client.delete(sandbox, 90, true); report.cleanup = true; }
    catch { report.cleanupError = `Delete disposable sandbox ${sandbox.id}`; process.exitCode = 1; }
  }
  if (ownedSnapshot && (!sandbox || report.cleanup)) {
    try {
      const existing = await client.snapshot.get(ownedSnapshot);
      await client.snapshot.delete(existing);
      report.snapshotCleanup = true;
    } catch (error) {
      report.snapshotCleanupError = redactLogs(error instanceof Error ? error.message : String(error), deployment.secrets);
      process.exitCode = 1;
    }
  }
  report.finishedAt = new Date().toISOString();
  await writeFile(`.softbox/phase0/${name}.json`, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
}
