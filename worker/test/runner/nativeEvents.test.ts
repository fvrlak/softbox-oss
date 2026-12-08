// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { nativeEvents } from "../../src/runner/nativeEvents";
const mocks = vi.hoisted(() => ({ docker: vi.fn(async () => "") }));
vi.mock("../../src/runner/docker", () => mocks);
vi.mock("node:fs/promises", async original => ({ ...await original<typeof import("node:fs/promises")>(), chown: vi.fn(async () => {}) }));
const roots: string[] = [], closes: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(closes.splice(0).map(close => close())); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); vi.clearAllMocks(); });
async function fixture(complete: (event: any) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "native-hook-")); roots.push(dir);
  closes.push(await nativeEvents(dir, "container", complete));
  return (body: unknown) => new Promise<number>(resolve => {
    const req = request({ socketPath: join(dir, "turn.sock"), path: "/turn", method: "POST", agent: false }, res => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
    req.end(JSON.stringify(body));
  });
}
const event = () => ({ session_id: randomUUID(), turn_id: "turn", hook_event_name: "Stop", cwd: "/workspace", model: "model", last_assistant_message: "done" });
it("freezes the entire app before capture and unfreezes it even if capture fails", async () => {
  const complete = vi.fn(async () => { expect(mocks.docker.mock.calls.at(-1)).toEqual([["pause", "container"]]); throw Error("capture failed"); });
  const send = await fixture(complete);
  expect(await send(event())).toBe(409);
  expect(mocks.docker).toHaveBeenLastCalledWith(["unpause", "container"]);
  expect(await send({ ...event(), cwd: "/other" })).toBe(409);
  expect(complete).toHaveBeenCalledTimes(1);
});
it("admits one capture at a time and never lets rejected requests clear its lock", async () => {
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  const complete = vi.fn(() => waiting);
  const send = await fixture(complete);
  const first = send(event()); await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
  expect(await send(event())).toBe(409); expect(await send(event())).toBe(409);
  finish(); expect(await first).toBe(200);
  expect(complete).toHaveBeenCalledTimes(1);
});
