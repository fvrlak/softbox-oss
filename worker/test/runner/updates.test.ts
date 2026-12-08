import { describe, it, expect, vi } from "vitest";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  UpdateController,
  UpdateEnvironmentUnavailable,
  verifyRelease,
  type UpdateDriver,
} from "../../src/runner/updateController";
import {
  durableJson,
  readUpdateJson,
  reportedUpdate,
  updateBlocksWork,
  updatePath,
  type UpdateJournal,
  type UpdateRequest,
  type InstalledRunner,
} from "../../src/runner/updateState";
import type { RunnerRelease } from "../../src/shared/runnerRelease";

const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey
  .export({ type: "spki", format: "pem" })
  .toString();
const release: RunnerRelease = {
  format: 1,
  version: "7.0.1",
  commit: "a".repeat(40),
  protocol: 1,
  metadataFormat: 1,
  controllerFormat: 1,
  architecture: "linux/amd64",
  minimumFreeBytes: 2147483648,
  runnerImage: `ghcr.io/softbox/runner@sha256:${"b".repeat(64)}`,
  toolchainImage: `ghcr.io/softbox/toolchain@sha256:${"c".repeat(64)}`,
  notes: "Test release",
};
function request(
  choice: UpdateRequest["choice"] = "now",
  revision = 1,
  patch = {},
): UpdateRequest {
  const payload = JSON.stringify({ ...release, ...patch });
  return {
    payload,
    signature: sign(null, Buffer.from(payload), keys.privateKey).toString(
      "base64",
    ),
    choice,
    revision,
  };
}
function fixture() {
  let now = 1000,
    boot = "boot-a",
    idle = true,
    healthy = true;
  const old: InstalledRunner = {
    image: `sha256:${"d".repeat(64)}`,
    config: {
      format: 1,
      provider: "vps",
      root: "/var/lib/softbox",
      runnerVersion: "7.0.0",
      toolchainImage: `sha256:${"e".repeat(64)}`,
      registryHosts: ["registry.npmjs.org"],
      convexUrl: "https://test.convex.cloud",
      workspaceId: "workspace",
    },
  };
  let saved: UpdateJournal | null = null;
  const driver: UpdateDriver = {
    now: () => now,
    boot: async () => boot,
    installed: async () => structuredClone(old),
    prepare: vi.fn(async () => {}),
    drained: async () => idle,
    authorize: vi.fn(async () => {}),
    replace: vi.fn(async () => {}),
    healthy: async () => healthy,
    save: vi.fn(async (journal) => {
      saved = structuredClone(journal);
    }),
  };
  const controller = new UpdateController(driver, publicKey, null);
  return {
    driver,
    controller,
    old,
    saved: () => saved,
    advance: (value: number) => {
      now += value;
    },
    reboot: () => {
      boot = "boot-b";
    },
    idle: (value: boolean) => {
      idle = value;
    },
    healthy: (value: boolean) => {
      healthy = value;
    },
  };
}

describe("signed runner releases", () => {
  it("rejects tampering, another signer, unsupported protocols/metadata and executable hooks", () => {
    expect(verifyRelease(request(), publicKey).version).toBe("7.0.1");
    expect(() =>
      verifyRelease(
        { ...request(), payload: request().payload.replace("7.0.1", "7.0.2") },
        publicKey,
      ),
    ).toThrow();
    const other = generateKeyPairSync("ed25519")
      .publicKey.export({ type: "spki", format: "pem" })
      .toString();
    expect(() => verifyRelease(request(), other)).toThrow();
    for (const patch of [
      { protocol: 2 },
      { metadataFormat: 2 },
      { controllerFormat: 2 },
      { runnerImage: "ghcr.io/softbox/runner:latest" },
      { hook: "rm -rf /apps" },
      { architecture: "linux/arm64" },
    ])
      expect(() =>
        verifyRelease(request("now", 1, patch), publicKey),
      ).toThrow();
  });
});
describe("runner update controller", () => {
  it("retains next-restart across Docker startup unavailability and resumes after recovery", async () => {
    const f = fixture();
    const pending = request("next-restart");
    await f.controller.tick(pending);
    f.reboot();
    vi.mocked(f.driver.prepare).mockRejectedValueOnce(new UpdateEnvironmentUnavailable());
    const restarted = new UpdateController(f.driver, publicKey, f.saved());
    await restarted.recover();
    await restarted.tick(pending);
    expect(f.saved()?.phase).toBe("scheduled");
    expect(f.saved()?.observedBoot).toBe("boot-a");
    expect(f.driver.replace).not.toHaveBeenCalled();
    await restarted.tick(pending);
    expect(f.saved()?.phase).toBe("draining");
    await restarted.tick(pending);
    await restarted.tick(pending);
    expect(f.saved()?.phase).toBe("done");
  });
  it("persists Later without downloading or activating", async () => {
    const f = fixture();
    await f.controller.tick(request("later"));
    await new UpdateController(f.driver, publicKey, f.saved()).tick(
      request("later"),
    );
    expect(f.driver.prepare).not.toHaveBeenCalled();
    expect(f.driver.replace).not.toHaveBeenCalled();
    expect(f.saved()?.request.choice).toBe("later");
  });
  it("stages next-restart but only activates after a changed runner boot", async () => {
    const f = fixture();
    await f.controller.tick(request("next-restart"));
    expect(f.driver.prepare).toHaveBeenCalled();
    expect(f.driver.replace).not.toHaveBeenCalled();
    const resumed = new UpdateController(f.driver, publicKey, f.saved());
    await resumed.tick(request("next-restart"));
    expect(resumed.journal?.phase).toBe("scheduled");
    f.reboot();
    await resumed.tick(request("next-restart"));
    expect(resumed.journal?.phase).toBe("draining");
    await resumed.tick(request("next-restart"));
    expect(resumed.journal?.phase).toBe("probing");
    await resumed.tick(request("next-restart"));
    expect(resumed.journal?.phase).toBe("done");
    expect(f.driver.replace).toHaveBeenCalledTimes(1);
  });
  it("drains work and preserves config identity while changing only release and future toolchain", async () => {
    const f = fixture();
    f.idle(false);
    await f.controller.tick(request());
    await f.controller.tick(request());
    expect(f.driver.replace).not.toHaveBeenCalled();
    f.idle(true);
    await f.controller.tick(request());
    expect(f.driver.authorize).toHaveBeenCalledWith(1);
    expect(f.driver.replace).toHaveBeenCalledWith(release.runnerImage, {
      ...f.old.config,
      runnerVersion: "7.0.1",
      toolchainImage: release.toolchainImage,
    });
    expect(f.saved()?.previous).toEqual(f.old);
    await f.controller.tick(request());
    expect(f.saved()?.phase).toBe("done");
  });
  it("leaves active work running on drain timeout, and needs a new explicit request", async () => {
    const f = fixture();
    f.idle(false);
    await f.controller.tick(request());
    f.advance(600001);
    await f.controller.tick(request());
    expect(f.saved()?.phase).toBe("failed");
    f.idle(true);
    await f.controller.tick(request());
    expect(f.driver.replace).not.toHaveBeenCalled();
    await f.controller.tick(request("now", 2));
    await f.controller.tick(request("now", 2));
    expect(f.driver.replace).toHaveBeenCalledTimes(1);
  });
  it("honors a newer Later choice during draining and refuses a stale activation grant", async () => {
    const f = fixture();
    await f.controller.tick(request());
    await f.controller.tick(request("later", 2));
    expect(f.driver.replace).not.toHaveBeenCalled();
    await f.controller.tick(request("now", 3));
    vi.mocked(f.driver.authorize).mockRejectedValueOnce(
      new Error("choice changed"),
    );
    await f.controller.tick(request("now", 3));
    expect(f.saved()?.phase).toBe("failed");
    expect(f.driver.replace).not.toHaveBeenCalled();
  });
  it("does not stop the old runner on missing images or low disk space", async () => {
    const f = fixture();
    vi.mocked(f.driver.prepare).mockRejectedValueOnce(new Error("disk full"));
    await f.controller.tick(request());
    expect(f.saved()?.phase).toBe("failed");
    expect(f.driver.replace).not.toHaveBeenCalled();
  });
  it("rolls back after failed health and retains the old identity", async () => {
    const f = fixture();
    f.healthy(false);
    await f.controller.tick(request());
    await f.controller.tick(request());
    f.advance(120001);
    await f.controller.tick(request());
    expect(f.saved()?.phase).toBe("rollback");
    await expect(f.controller.tick(null)).rejects.toThrow("remains paused");
    expect(f.saved()?.phase).toBe("rollback");
    f.healthy(true);
    await f.controller.tick(null);
    expect(f.driver.replace).toHaveBeenLastCalledWith(
      f.old.image,
      f.old.config,
    );
    expect(f.saved()?.phase).toBe("failed");
    expect(f.saved()?.previous).toEqual(f.old);
  });
  it.each(["switching", "probing", "rollback"] as const)(
    "recovers a power loss in %s before accepting any new release",
    async (phase) => {
      const f = fixture();
      await f.controller.tick(request());
      await f.controller.tick(request());
      const saved = { ...f.saved()!, phase };
      const recovered = new UpdateController(f.driver, publicKey, saved);
      await recovered.recover();
      await recovered.tick(request("now", 9));
      expect(f.driver.replace).toHaveBeenLastCalledWith(
        f.old.image,
        f.old.config,
      );
      expect(recovered.journal?.request.revision).toBe(1);
      expect(recovered.journal?.phase).toBe("failed");
    },
  );
  it("persists corrupt-signature failures without modifying the installation", async () => {
    const f = fixture();
    await f.controller.tick({ ...request(), signature: "x".repeat(86) + "==" });
    expect(f.saved()?.phase).toBe("failed");
    expect(f.driver.replace).not.toHaveBeenCalled();
  });
});

it("journal activation and rollback leave actual app files unchanged and fail closed on corrupt metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "softbox-update-preservation-"));
  try {
    await mkdir(join(root, "releases"));
    const files = [
      "workspaces/app_a/src/App.tsx",
      "workspaces/app_a/node_modules/package/index.js",
      "artifacts/app_a/v1/manifest.json",
      "volumes/app_a/sqlite/data.db",
      "workspaces/app_a/softbox.config.json",
    ];
    for (const path of files) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), `preserve ${path}`);
    }
    const snapshot = () =>
      Promise.all(
        files.map(async (path) =>
          createHash("sha256")
            .update(await readFile(join(root, path)))
            .digest("hex"),
        ),
      );
    const before = await snapshot();
    const f = fixture();
    f.driver.save = (journal) =>
      durableJson(updatePath(root, "journal"), journal);
    await f.controller.tick(request());
    expect(updateBlocksWork(root)).toBe(true);
    await f.controller.tick(request());
    expect(
      readUpdateJson<UpdateJournal>(updatePath(root, "journal"))?.previous,
    ).toEqual(f.old);
    await f.controller.tick(request());
    expect(updateBlocksWork(root)).toBe(false);
    expect(reportedUpdate(root).state).toBe("current");
    expect(await snapshot()).toEqual(before);
    await durableJson(updatePath(root, "journal"), {
      format: 2,
      phase: "done",
    });
    expect(updateBlocksWork(root)).toBe(true);
    await writeFile(updatePath(root, "journal"), "{broken");
    expect(updateBlocksWork(root)).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
