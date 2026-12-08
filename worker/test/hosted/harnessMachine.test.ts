// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MachineValidationUnavailable, validateHarnessMachine } from "../../src/harnesses/machine";
import { HarnessError } from "../../src/harnesses/types";
import type { RunnerConfig } from "../../src/runner/config";
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "harness-machine-"));
  roots.push(root);
  await mkdir(join(root, "credentials"));
  await writeFile(join(root, "credentials", "machine.json"), JSON.stringify({
    url: "https://test.convex.cloud", workspaceId: "workspace", machineId: "machine",
    protocolVersion: 1, token: "machine-token",
  }), { mode: 0o600 });
  return { root, convexUrl: "https://test.convex.cloud", workspaceId: "workspace" } as RunnerConfig;
}
it("distinguishes unreachable validation from rejected authorization", async () => {
  const config = await fixture();
  const fetch = vi.fn().mockRejectedValue(new TypeError("Network unavailable"));
  vi.stubGlobal("fetch", fetch);
  await expect(validateHarnessMachine(config)).rejects.toBeInstanceOf(MachineValidationUnavailable);
  for (const status of [429, 503]) {
    fetch.mockResolvedValue(new Response("Unavailable", { status }));
    await expect(validateHarnessMachine(config)).rejects.toBeInstanceOf(MachineValidationUnavailable);
  }
  fetch.mockResolvedValue(new Response(JSON.stringify({ status: "error", errorMessage: "Machine revoked" })));
  const denied = await validateHarnessMachine(config).catch(error => error);
  expect(denied).toBeInstanceOf(HarnessError);
  expect(denied.code).toBe("authentication");
  fetch.mockResolvedValue(new Response(JSON.stringify({ status: "success", value: { machineId: "machine", workspaceId: "workspace" } })));
  await expect(validateHarnessMachine(config)).resolves.toBeUndefined();
  await expect(validateHarnessMachine({ ...config, workspaceId: "foreign" })).rejects.toMatchObject({ code: "authentication" });
});
