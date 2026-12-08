import { createHash } from "node:crypto";
import { DaytonaNotFoundError } from "@daytona/sdk";
import { expect, it, vi } from "vitest";
import {
  createSetupSandbox,
  fetchRunnerPackage,
  machineJson,
} from "../../src/machines/daytonaSetup";

it("reads the CLI record when Daytona combines Node warnings and JSON", () => {
  const warning =
    "(node:110) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n(Use `node --trace-warnings ...` to show where the warning was created)\n";
  expect(machineJson(warning + "null\n")).toBeNull();
  expect(
    machineJson(warning + '{"codeHash":"abc","fingerprint":"def"}\n'),
  ).toEqual({ codeHash: "abc", fingerprint: "def" });
  expect(() => machineJson(warning)).toThrow("Invalid machine response");
  expect(() => machineJson("{}\n{}")).toThrow("Invalid machine response");
});

it("accepts only the hosted release's pinned package and rejects modified bytes", async () => {
  const bytes = Buffer.from("release context");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ format: 1, sha256, file: `${sha256}.tgz` }),
    )
    .mockResolvedValueOnce(new Response(bytes));
  expect((await fetchRunnerPackage("staging", request)).bytes).toEqual(bytes);
  expect(request.mock.calls[1][0]).toBe(
    `https://staging.softbox.ai/runner/${sha256}.tgz`,
  );
  const altered = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ format: 1, sha256, file: `${sha256}.tgz` }),
    )
    .mockResolvedValueOnce(new Response("altered"));
  await expect(fetchRunnerPackage("staging", altered)).rejects.toThrow(
    "verification",
  );
  await expect(fetchRunnerPackage("local", request)).rejects.toThrow(
    "Hosted environment",
  );
  const external = vi
    .fn()
    .mockResolvedValue(
      Response.json({ format: 1, sha256, file: "https://other.test/code" }),
    );
  await expect(fetchRunnerPackage("staging", external)).rejects.toThrow(
    "Invalid runner release",
  );
  expect(external).toHaveBeenCalledTimes(1);
});

it("recovers a sandbox by its deterministic name after a lost create response", async () => {
  const sandbox = { id: "same", labels: { "softbox-setup": "softbox-one" } };
  const client = {
    get: vi.fn().mockResolvedValue(sandbox),
    create: vi.fn(),
    snapshot: { create: vi.fn() },
  };
  expect(await createSetupSandbox(client as any, "softbox-one")).toBe(sandbox);
  expect(client.create).not.toHaveBeenCalled();
  client.get.mockRejectedValue(new Error("Provider unavailable"));
  await expect(
    createSetupSandbox(client as any, "softbox-one"),
  ).rejects.toThrow("Provider unavailable");
  expect(client.create).not.toHaveBeenCalled();
});

it("creates a private persistent sandbox only after a confirmed not-found response", async () => {
  const client = {
    get: vi.fn().mockRejectedValue(new DaytonaNotFoundError("missing")),
    create: vi.fn().mockResolvedValue({ id: "new" }),
    snapshot: { get: vi.fn().mockResolvedValue({ name: "softbox-one" }) },
  };
  await createSetupSandbox(client as any, "softbox-one");
  expect(client.create).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "softbox-one",
      public: false,
      autoStopInterval: 15,
      autoDeleteInterval: -1,
    }),
    expect.anything(),
  );
});
