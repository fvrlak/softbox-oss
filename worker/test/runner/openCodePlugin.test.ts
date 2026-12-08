// @vitest-environment node
import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
import { SoftboxPreview } from "../../src/runner/openCodePlugin";
import { nativeTurnSchema } from "../../src/shared/codexTerminal";
const f = vi.hoisted(() => ({ turns: [] as unknown[], fail: false }));
vi.mock("node:http", () => ({ request: (_: unknown, callback: (res: any) => void) => {
  const req = new EventEmitter() as any;
  req.end = (data: string) => {
    f.turns.push(JSON.parse(data));
    const res = Object.assign(new EventEmitter(), { statusCode: f.fail ? 409 : 200, resume() {} });
    callback(res);
    queueMicrotask(() => res.emit("end"));
  };
  return req;
} }));
beforeEach(() => { f.turns = []; f.fail = false; });
async function fixture() {
  const info = { id: "msg_completed", role: "assistant", time: { completed: 123 }, finish: "stop", providerID: "opencode", modelID: "kimi-test" };
  const client = { session: { get: vi.fn(async () => ({ data: {} as any })), messages: vi.fn(async () => ({ data: [{ info }] })) }, tui: { showToast: vi.fn(async () => {}) } };
  const hooks = await SoftboxPreview({ client });
  const idle = () => hooks.event({ event: { type: "session.idle", properties: { sessionID: "ses_private" } } });
  return { hooks, client, info, idle };
}
it("captures successful native turns once without publishing transcripts", async () => {
  const { idle } = await fixture();
  await idle(); await idle();
  expect(f.turns).toHaveLength(1);
  expect(nativeTurnSchema.parse(f.turns[0])).toMatchObject({ model: "opencode/kimi-test", turn_id: "msg_completed", last_assistant_message: null });
  expect(JSON.stringify(f.turns)).not.toContain("ses_private");
});
it("ignores subagent work and unfinished or failed turns", async () => {
  const { client, info, idle } = await fixture();
  client.session.get.mockResolvedValueOnce({ data: { parentID: "parent" } });
  await idle();
  info.finish = "tool-calls"; await idle();
  info.finish = "stop"; (info as any).error = { message: "private" }; await idle();
  expect(f.turns).toHaveLength(0);
});
it("reports capture failure and allows the completed turn to retry", async () => {
  const { client, idle } = await fixture();
  f.fail = true; await idle();
  expect(client.tui.showToast).toHaveBeenCalledOnce();
  f.fail = false; await idle();
  expect(f.turns).toHaveLength(2);
});
