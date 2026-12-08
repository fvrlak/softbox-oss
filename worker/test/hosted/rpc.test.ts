// @vitest-environment node
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { expect, it } from "vitest";
import { CodexRpc } from "../../src/hosted/rpc";
it("frames split JSON messages, refuses interactive RPC, and rejects requests on process exit", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  let sent = "";
  child.stdin.on("data", (data) => {
    sent += data;
  });
  const rpc = new CodexRpc(child as unknown as ChildProcessWithoutNullStreams);
  const request = rpc.request("account/read", {});
  child.stdout.write('{"id":1,"result":');
  child.stdout.write('{"account":null}}\n');
  expect(await request).toEqual({ account: null });
  child.stdout.write(
    '{"id":42,"method":"item/commandExecution/requestApproval","params":{}}\n',
  );
  expect(sent).toContain('"code":-32601');
  const pending = rpc.request("account/read", {});
  child.emit("exit", 1);
  await expect(pending).rejects.toThrow("stopped");
});
