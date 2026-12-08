import { DaytonaNotFoundError, type Daytona } from "@daytona/sdk";
import { expect, it, vi } from "vitest";
import { deleteResetResource } from "../src/machines/resetDaytona";

function client() {
  const sandbox = {
    id: "sandbox-test",
    state: "started",
    labels: { "softbox-setup": "softbox-setup1" },
    stop: vi.fn(),
  };
  const sdk = {
    get: vi
      .fn()
      .mockResolvedValueOnce(sandbox)
      .mockRejectedValue(new DaytonaNotFoundError("gone")),
    delete: vi.fn(),
    snapshot: {
      get: vi
        .fn()
        .mockResolvedValueOnce({})
        .mockRejectedValue(new DaytonaNotFoundError("gone")),
      delete: vi.fn(),
    },
  };
  return {
    sandbox,
    sdk,
    instance: sdk as unknown as Daytona,
    verify: vi.fn().mockResolvedValue(undefined),
  };
}
it("checks resolved ownership, stops the running sandbox and verifies deletion", async () => {
  const { sandbox, sdk, instance, verify } = client();
  await deleteResetResource(
    instance,
    { reference: "sandbox-test", setupName: "softbox-setup1" },
    null,
    verify,
  );
  expect(verify).toHaveBeenCalledWith("sandbox-test");
  expect(sandbox.stop).toHaveBeenCalledWith(90);
  expect(sdk.delete).toHaveBeenCalledWith(sandbox, 90, true);
  expect(sdk.get).toHaveBeenCalledTimes(2);
});
it("never deletes a sandbox with mismatched setup labels", async () => {
  const { sandbox, sdk, instance, verify } = client();
  await expect(
    deleteResetResource(
      instance,
      { reference: "sandbox-test", setupName: "softbox-other" },
      null,
      verify,
    ),
  ).rejects.toThrow("ownership");
  expect(sandbox.stop).not.toHaveBeenCalled();
  expect(sdk.delete).not.toHaveBeenCalled();
});
it("checks the resolved ID of a fallback name before deleting any remote resource", async () => {
  const { sandbox, sdk, instance, verify } = client();
  verify.mockRejectedValueOnce(new Error("Referenced by another owner"));
  await expect(
    deleteResetResource(
      instance,
      { reference: "softbox-setup1", setupName: "softbox-setup1" },
      null,
      verify,
    ),
  ).rejects.toThrow("another owner");
  expect(verify).toHaveBeenCalledWith("sandbox-test");
  expect(sandbox.stop).not.toHaveBeenCalled();
  expect(sdk.delete).not.toHaveBeenCalled();
});
it("treats only an explicit provider 404 as an already-deleted sandbox", async () => {
  const { sdk, instance, verify } = client();
  sdk.get.mockReset().mockRejectedValueOnce(new Error("Invalid credentials"));
  await expect(
    deleteResetResource(instance, { reference: "sandbox-test" }, null, verify),
  ).rejects.toThrow("credentials");
  expect(sdk.delete).not.toHaveBeenCalled();
  sdk.get.mockRejectedValueOnce(new DaytonaNotFoundError("gone"));
  await expect(
    deleteResetResource(instance, { reference: "sandbox-test" }, null, verify),
  ).resolves.toBeUndefined();
});
it("does not mark asynchronous deletion complete while the sandbox still exists", async () => {
  const { sandbox, sdk, instance, verify } = client();
  sdk.get.mockReset().mockResolvedValue(sandbox);
  await expect(
    deleteResetResource(instance, { reference: "sandbox-test" }, null, verify),
  ).rejects.toThrow("not finished");
});
it("deletes only the setup-specific snapshot and verifies its absence", async () => {
  const { sdk, instance, verify } = client();
  await deleteResetResource(instance, null, "softbox-setup1", verify);
  expect(sdk.snapshot.delete).toHaveBeenCalledWith("softbox-setup1");
  expect(sdk.get).not.toHaveBeenCalled();
  await expect(
    deleteResetResource(instance, null, "shared-snapshot", verify),
  ).rejects.toThrow("Invalid");
});
