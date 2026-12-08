import { mkdtemp, rm, writeFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { machineToken } from "../../src/machines/credential";
afterEach(() => vi.unstubAllEnvs());
it("reads rotated credentials on reconnect and rejects a file for another deployment", async () => {
  const dir = await mkdtemp(join(tmpdir(), "softbox-credential-"));
  try {
    const file = join(dir, "machine.json");
    const saved = {
      url: "https://development.convex.cloud",
      machineId: "machine",
      workspaceId: "workspace",
      protocolVersion: 1,
      token: `sbm1.${"a".repeat(64)}`,
    };
    await writeFile(file, JSON.stringify(saved), { mode: 0o600 });
    vi.stubEnv("SOFTBOX_MACHINE_CREDENTIAL_FILE", file);
    expect(machineToken(saved.url)).toBe(saved.token);
    expect(() => machineToken("https://other.convex.cloud")).toThrow(
      "another deployment",
    );
    const next = `sbm1.${"b".repeat(64)}`;
    await writeFile(file + ".next", JSON.stringify({ ...saved, token: next }), {
      mode: 0o600,
    });
    await rename(file + ".next", file);
    expect(machineToken(saved.url)).toBe(next);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("does not use the retired global runtime token as machine authentication", () => {
  vi.stubEnv("SOFTBOX_MACHINE_CREDENTIAL_FILE", "");
  vi.stubEnv("SOFTBOX_MACHINE_TOKEN", "");
  vi.stubEnv("SOFTBOX_RUNTIME_TOKEN", "retired-token");
  expect(machineToken()).toBeFalsy();
});
