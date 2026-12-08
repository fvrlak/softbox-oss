import { expect, it, vi } from "vitest";
import { resetArguments } from "../src/shared/accountReset";
import {
  runAccountReset,
  type ResetOperator,
} from "../src/accountResetOperator";
const base = ["--env", "production", "--email", "test-account@example.invalid"];
const execute = [
  ...base,
  "--execute",
  "--confirm-email",
  "test-account@example.invalid",
];
function operator() {
  const calls: string[] = [];
  const op: ResetOperator = {
    users: vi
      .fn()
      .mockResolvedValue([{ id: "user_test", email: "test-account@example.invalid" }]),
    deleteUser: vi.fn(async () => {
      calls.push("delete-login");
    }),
    query: vi.fn().mockResolvedValue({ fingerprint: "preview", blockers: [] }),
    mutation: vi.fn(async (name) => {
      calls.push(name);
      return { phase: name.endsWith("begin") ? "external" : "login" };
    }),
    action: vi.fn(async () => {
      calls.push("external");
      return { done: true };
    }),
    report: vi.fn(),
  };
  return { op, calls };
}
it("requires an explicit environment, a designated exact email and execution confirmation", () => {
  expect(() => resetArguments(["--email", "test-account@example.invalid"])).toThrow(
    "--env",
  );
  expect(() =>
    resetArguments([
      "--env",
      "production",
      "--email",
      "test.account@example.invalid",
    ]),
  ).toThrow("exact email");
  expect(() => resetArguments([...base, "--execute"])).toThrow(
    "--confirm-email",
  );
  expect(() => resetArguments([...base, "--force"])).toThrow("Unknown");
});
it("makes the default command entirely read-only, including --delete-login previews", async () => {
  const { op } = operator();
  await runAccountReset([...base, "--delete-login"], op);
  expect(op.query).toHaveBeenCalled();
  expect(op.mutation).not.toHaveBeenCalled();
  expect(op.action).not.toHaveBeenCalled();
  expect(op.deleteUser).not.toHaveBeenCalled();
});
it("retains the WorkOS login unless requested and deletes it only after external and database cleanup", async () => {
  const first = operator();
  await runAccountReset(execute, first.op);
  expect(first.op.deleteUser).not.toHaveBeenCalled();
  const second = operator();
  await runAccountReset([...execute, "--delete-login"], second.op);
  expect(second.calls).toEqual([
    "accountReset:begin",
    "external",
    "accountReset:clearBatch",
    "delete-login",
    "accountReset:finish",
  ]);
});
it("stops on provider failure without deleting records or the login", async () => {
  const { op } = operator();
  vi.mocked(op.action).mockRejectedValueOnce(new Error("Provider unavailable"));
  await expect(
    runAccountReset([...execute, "--delete-login"], op),
  ).rejects.toThrow("unavailable");
  expect(op.mutation).toHaveBeenCalledTimes(1);
  expect(op.deleteUser).not.toHaveBeenCalled();
});
it("resumes a purge after WorkOS deletion succeeded but the final response was lost", async () => {
  const { op, calls } = operator();
  vi.mocked(op.users).mockResolvedValue([]);
  vi.mocked(op.query).mockImplementation(async (name) =>
    name.endsWith("find")
      ? [{ ownerId: "user_test", deleteLogin: true, phase: "login" }]
      : { resume: true, phase: "login", deleteLogin: true },
  );
  vi.mocked(op.mutation).mockImplementation(async (name) => {
    calls.push(name);
    return { phase: "login" };
  });
  await runAccountReset([...execute, "--delete-login"], op);
  expect(op.deleteUser).not.toHaveBeenCalled();
  expect(calls).toEqual([
    "accountReset:begin",
    "accountReset:clearBatch",
    "accountReset:finish",
  ]);
});
