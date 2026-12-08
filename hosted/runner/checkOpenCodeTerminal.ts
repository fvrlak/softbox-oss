// Run as root on a Docker host against the immutable toolchain image before
// advertising a runner release. No hosted state or real provider key is used.
import assert from "node:assert/strict";
import { chown, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { openOpenCodeTerminal } from "../../worker/src/harnesses/transport";
import { CodexTerminalSession } from "../../worker/src/harnesses/codexTerminal";
import { NativePreviews } from "../../worker/src/runner/nativePreviews";
import { capturedWorkspace } from "../../worker/src/runner/capturedSource";
import type { NativeSource } from "../../worker/src/shared/codexTerminal";
import { docker } from "../../worker/src/runner/docker";
import type { RunnerConfig } from "../../worker/src/runner/config";

const image = process.argv[2];
assert(/^ghcr\.io\/[a-z0-9/_-]+@sha256:[a-f0-9]{64}$/.test(image), "Use an immutable toolchain image");
assert.equal(process.getuid?.(), 0, "Container startup verification needs root for UID 1000 ownership");
await docker(["pull", image], { timeout: 180000 });
const root = await mkdtemp(join(tmpdir(), "softbox-opencode-startup-"));
let session: CodexTerminalSession | undefined;
let transport: Awaited<ReturnType<typeof openOpenCodeTerminal>> | undefined;
try {
  const home = join(root, "home");
  const workspace = join(root, "workspaces", "fixture");
  for (const directory of [home, workspace]) {
    await mkdir(directory, { recursive: true });
    await chown(directory, 1000, 1000);
  }
  await cp("starters/tasks", workspace, { recursive: true,
    filter: source => !["node_modules", "dist", ".git"].includes(basename(source)) && !source.endsWith(".tsbuildinfo"),
  });
  const own = async (path: string) => {
    await chown(path, 1000, 1000);
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await own(child);
      else await chown(child, 1000, 1000);
    }
  };
  const nativeConfig = join(home, ".config", "opencode");
  await mkdir(nativeConfig, { recursive: true });
  // A model stub bound only inside this container exercises real native events
  // without sending prompts to a provider or requiring a real key.
  await writeFile(join(nativeConfig, "opencode.json"), JSON.stringify({
    model: "opencode/softbox-test", small_model: "opencode/softbox-test",
    provider: { opencode: { npm: "@ai-sdk/openai-compatible",
      options: { baseURL: "http://127.0.0.1:4099/v1", apiKey: "local-test-key" },
      models: { "softbox-test": { name: "Softbox fixture", limit: { context: 16000, output: 1000 } } },
    } },
  }));
  await own(home);
  await own(workspace);
  const auth = join(root, "connection.json");
  await writeFile(auth, JSON.stringify({ provider: "opencode", apiKey: "softbox-startup-test-key" }), { mode: 0o600 });
  await chown(auth, 1000, 1000);
  const config: RunnerConfig = { format: 1, provider: "vps", root, runnerVersion: "startup-check", toolchainImage: image, registryHosts: ["registry.npmjs.org"] };
  const captures: NativeSource[] = [];
  const previews = new NativePreviews(config, async (appId, source) => {
    assert.equal(appId, "fixture"); captures.push(source); return "fixture-job";
  }, undefined, "opencode");
  await previews.prepare("fixture", 1);
  transport = await openOpenCodeTerminal(config, home, "fixture", { cols: 100, rows: 30 }, event => previews.complete("fixture", 1, event), auth);
  session = new CodexTerminalSession("fixture", 1, transport, async () => {}, { cols: 100, rows: 30 });
  let output = "";
  const detach = session.attach(event => { if (event.type === "output") output = (output + event.data).slice(-500000); });
  try {
    const deadline = Date.now() + 120000;
    let ready = false;
    while (session.running && Date.now() < deadline) {
      assert(!/Failed to initialize OpenTUI|failed to map segment|Unexpected server error/i.test(output), "OpenCode failed inside its isolated terminal");
      const screen = await session.snapshot();
      if (/Ask anything/.test(screen.snapshot)) { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert(ready && session.running, "OpenCode did not reach its native prompt inside the isolated terminal");
    const container = transport.child.spawnargs.at(-1)!;
    assert(/^softbox-harness-[a-f0-9]{24}$/.test(container));
    const modelServer = `
      const {createServer}=require('node:http');
      createServer(async(req,res)=>{
        for await(const chunk of req){}
        if(!req.url.endsWith('/chat/completions')){res.writeHead(404).end('{}');return;}
        const base={id:'fixture',object:'chat.completion.chunk',created:123,model:'softbox-test'};
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        for(const choice of [
          {index:0,delta:{role:'assistant',content:'Completed the fixture turn.'},finish_reason:null},
          {index:0,delta:{},finish_reason:'stop'}
        ])res.write('data: '+JSON.stringify({...base,choices:[choice]})+String.fromCharCode(10,10));
        res.end('data: [DONE]'+String.fromCharCode(10,10));
      }).listen(4099,'127.0.0.1');
    `;
    await docker(["exec", "--detach", "--user", "1000:1000", container, "node", "-e", modelServer]);
    await new Promise(resolve => setTimeout(resolve, 1000));
    // Run the same install/build sequence through OpenCode's native shell mode.
    // This keeps the TUI, pnpm and build processes inside the SAME memory limit.
    // Shell mode performs no AI request, so the dummy key is sufficient.
    await session.write("!");
    await new Promise(resolve => setTimeout(resolve, 150));
    await session.write("pnpm install && pnpm build && pnpm exec tsc --noEmit && printf ok > /workspace/.softbox-install-build-ok");
    await session.write("\r");
    const buildDeadline = Date.now() + 300000;
    let built = false;
    while (session.running && Date.now() < buildDeadline) {
      if (await readFile(join(workspace, ".softbox-install-build-ok"), "utf8").catch(() => "") === "ok") { built = true; break; }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert(built && session.running, "OpenCode did not survive a real Tasks dependency install, Vite build and TypeScript check");
    // Complete a real native model turn and require the strict Unix-socket
    // router, source capture, and durable outbox to succeed with proxies active.
    const marker = "/* Softbox preview handoff fixture */";
    const css = join(workspace, "src", "index.css");
    await writeFile(css, await readFile(css, "utf8") + "\n" + marker + "\n");
    await session.write("Preview the app changes.\r");
    const captureDeadline = Date.now() + 60000;
    let captured = false;
    while (session.running && Date.now() < captureDeadline) {
      assert.equal(await previews.flush(), 0, "Native preview admission failed");
      for (const source of captures) {
        assert.equal(source.harness, "opencode");
        const snapshot = await capturedWorkspace(config, "fixture", source);
        if ((await readFile(join(snapshot, "src", "index.css"), "utf8")).includes(marker)) captured = true;
      }
      if (captured) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert(captured && session.running, "OpenCode did not hand its completed edit to the native preview queue");
    console.log(JSON.stringify({ isolatedOpenCodeStartup: true, tasksInstallAndBuild: true, typecheck: true, nativePreviewCaptured: true, dummyKeyOnly: true }));
  } finally { detach(); }
} finally {
  if (session) await session.close();
  else await transport?.close();
  await rm(root, { recursive: true, force: true });
}
