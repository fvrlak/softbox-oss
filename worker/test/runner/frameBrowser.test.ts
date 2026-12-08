// @vitest-environment node
import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

it("mounts an opaque app frame, serves only its bound API and denies shell/cookie access", async () => {
  const bundle = await build({
    stdin: {
      contents: `import { isolatedFrame } from './shell/src/runtimeFrame'; window.mountFixture = isolatedFrame;`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    alias: { "@shared": `${process.cwd()}/worker/src/shared` },
  });
  let sessionRequests = 0;
  const server = createServer((req, res) => {
    if (req.url === "/api/session") {
      sessionRequests++;
      res.end("secret");
      return;
    }
    if (req.url === "/runtime.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(bundle.outputFiles[0].text);
      return;
    }
    if (req.url === "/artifacts/apps/app_test/shared/entry.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(`import {label} from '/artifacts/apps/app_test/shared/chunk.js';
        export async function mount(ctx) {
          let parentDenied=false,cookieDenied=false;
          try {parent.document.body.innerHTML='escaped'} catch {parentDenied=true}
          try {document.cookie} catch {cookieDenied=true}
          try {await fetch('/api/session',{credentials:'include'})} catch {}
          const result=await ctx.api.request('/api/health');
          ctx.root.textContent=label;
          ctx.publishState({parentDenied,cookieDenied,backend:await result.json()});
          ctx.reportHealthy();
        } export function unmount() {}`);
      return;
    }
    if (req.url === "/artifacts/apps/app_test/shared/chunk.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end("export const label='isolated app'");
      return;
    }
    if (
      req.url ===
      "/__softbox/app-backend/app_test/version_test/preview/api/health"
    ) {
      res.setHeader("Content-Type", "application/json");
      res.end('{"connected":true}');
      return;
    }
    res.setHeader("Content-Type", "text/html");
    res.end(
      '<html><body><div id="host" style="height:300px"></div><script src="/runtime.js"></script></body></html>',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${(server.address() as any).port}`);
    const result = await page.evaluate(async () => {
      const state: any = { healthy: false };
      const base = "/artifacts/apps/app_test/shared/";
      const mounted = await (window as any).mountFixture({
        layer: document.getElementById("host"),
        versionId: "version_test",
        preview: true,
        manifest: {
          appId: "app_test",
          version: 1,
          backend: { contractVersion: 1, digest: "a".repeat(64) },
          entryUrl: base + "entry.js",
          cssUrls: [],
          chunkBaseUrl: base,
          assets: ["entry.js", "chunk.js"].map((name) => ({
            url: base + name,
            contentType: "text/javascript",
          })),
        },
        initialState: {},
        publishState: (value: any) => Object.assign(state, value),
        reportHealthy: () => {
          state.healthy = true;
        },
        reportError: (value: any) => {
          state.error = value.message;
        },
      });
      state.sandbox = mounted.frame.getAttribute("sandbox");
      state.document = mounted.frame.contentDocument;
      await mounted.unmount();
      return state;
    });
    expect(result).toMatchObject({
      healthy: true,
      parentDenied: true,
      cookieDenied: true,
      backend: { connected: true },
      sandbox: "allow-scripts allow-forms",
      document: null,
    });
    expect(errors).toEqual([]);
    expect(sessionRequests).toBe(0);
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 30000);

it("allows app form handlers and validation while blocking native form navigation", async () => {
  const bundle = await build({
    stdin: {
      contents: `import { isolatedFrame } from './shell/src/runtimeFrame'; import {inspectRuntimeFrame,refreshFrameInspection} from './shell/src/runtimeInspection'; window.mountFixture = isolatedFrame; window.inspectFixture = inspectRuntimeFrame; window.refreshFixture=refreshFrameInspection;`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    alias: { "@shared": `${process.cwd()}/worker/src/shared` },
  });
  const saves: string[] = [];
  let navigationRequests = 0;
  const server = createServer(async (req, res) => {
    if (req.url === "/runtime.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(bundle.outputFiles[0].text);
      return;
    }
    if (req.url === "/artifacts/apps/app_test/shared/entry.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(`export function mount(ctx) {
        ctx.root.innerHTML='<form id="save"><label>Task<input name="title" required></label><button>Add task</button></form><p id="result"></p><form id="native" action="/escape" method="POST"><input name="secret" value="blocked"><button>Navigate</button></form>';
        document.addEventListener('securitypolicyviolation', event => { ctx.root.dataset.blockedDirective=event.violatedDirective; });
        ctx.root.querySelector('#save').addEventListener('submit', async event => {
          event.preventDefault();
          const response=await ctx.api.request('/api/tasks/add',{method:'POST',body:JSON.stringify({title:new FormData(event.target).get('title')})});
          ctx.root.querySelector('#result').textContent=response.ok?'Saved':'Failed';
        });
        ctx.reportHealthy();
      } export function unmount() {}`);
      return;
    }
    if (
      req.url ===
      "/__softbox/app-backend/app_test/version_test/live/api/tasks/add"
    ) {
      let body = "";
      for await (const chunk of req) body += chunk;
      saves.push(body);
      res.setHeader("Content-Type", "application/json");
      res.end('{"ok":true}');
      return;
    }
    if (req.url === "/escape") {
      navigationRequests++;
      res.end("Forbidden destination");
      return;
    }
    res.setHeader("Content-Type", "text/html");
    res.end(
      '<div id="host" style="height:400px"></div><script src="/runtime.js"></script>',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as any).port}`);
    await page.evaluate(async () => {
      const base = "/artifacts/apps/app_test/shared/";
      await (window as any).mountFixture({
        layer: document.getElementById("host"),
        versionId: "version_test",
        manifest: {
          appId: "app_test",
          version: 1,
          backend: { contractVersion: 1, digest: "a".repeat(64) },
          entryUrl: base + "entry.js",
          cssUrls: [],
          chunkBaseUrl: base,
          assets: [{ url: base + "entry.js", contentType: "text/javascript" }],
        },
        initialState: {},
        publishState: () => {},
        reportHealthy: () => {},
        reportError: () => {},
      });
    });
    const frame = page.frameLocator("iframe");
    await frame.getByRole("textbox", { name: "Task", exact: true }).fill("Do not save while inspecting");
    await page.evaluate(() => {
      (window as any).inspectionEvents=[];
      (window as any).stopInspect=(window as any).inspectFixture(document.querySelector('iframe'),'elements',(e:any)=>(window as any).inspectionEvents.push(e));
    });
    await frame.getByRole("button", { name: "Add task", exact: true }).click();
    await expect.poll(()=>page.evaluate(()=>(window as any).inspectionEvents.filter((e:any)=>e.action==='target').length)).toBe(1);
    const selected=await page.evaluate(()=>(window as any).inspectionEvents.find((e:any)=>e.action==='target').target);
    expect(selected).toMatchObject({tagName:'button',role:'button',label:'Add task'});
    expect(selected.rect.width).toBeGreaterThan(0);
    expect(saves).toHaveLength(0);
    await page.evaluate((selector)=>{
      (window as any).refreshFixture(document.querySelector('iframe'),[selector]);
    },selected.selector);
    await expect.poll(()=>page.evaluate(()=>(window as any).inspectionEvents.some((e:any)=>e.action==='refresh'&&e.targets.some((t:any)=>t.label==='Add task')))).toBe(true);
    await page.evaluate(()=>{
      (window as any).stopInspect();
      (window as any).stopInspect=(window as any).inspectFixture(document.querySelector('iframe'),'pixels',(e:any)=>(window as any).inspectionEvents.push(e));
    });
    const bounds=(await page.locator('iframe').boundingBox())!;
    await page.mouse.move(bounds.x+40,bounds.y+80);
    await page.mouse.down();
    await page.mouse.move(bounds.x+180,bounds.y+180,{steps:4});
    await page.mouse.up();
    await expect.poll(()=>page.evaluate(()=>(window as any).inspectionEvents.filter((e:any)=>e.action==='region').length)).toBe(1);
    const region=await page.evaluate(()=>(window as any).inspectionEvents.find((e:any)=>e.action==='region').rect);
    expect(region.width).toBeCloseTo(140,0);
    expect(region.height).toBeCloseTo(100,0);
    await frame.getByRole("textbox", { name: "Task", exact: true }).press('Escape');
    await expect.poll(()=>page.evaluate(()=>(window as any).inspectionEvents.some((e:any)=>e.action==='cancel'))).toBe(true);
    await page.evaluate(()=>(window as any).stopInspect());
    await frame.getByRole("textbox", { name: "Task", exact: true }).fill("");
    await frame.getByRole("button", { name: "Add task", exact: true }).click();
    expect(saves).toHaveLength(0); // Native required-field validation still applies.
    await frame
      .getByRole("textbox", { name: "Task", exact: true })
      .fill("First task");
    await frame.getByRole("button", { name: "Add task", exact: true }).click();
    await expect.poll(() => saves.length, { timeout: 3000 }).toBe(1);
    expect(JSON.parse(saves[0])).toEqual({ title: "First task" });
    await frame
      .getByRole("textbox", { name: "Task", exact: true })
      .fill("Second task");
    await frame
      .getByRole("textbox", { name: "Task", exact: true })
      .press("Enter");
    await expect.poll(() => saves.length, { timeout: 3000 }).toBe(2);
    expect(JSON.parse(saves[1])).toEqual({ title: "Second task" });
    await frame.getByRole("button", { name: "Navigate", exact: true }).click();
    await frame.getByRole("textbox", { name: "Task", exact: true }).waitFor();
    await expect
      .poll(() => frame.locator("#root").getAttribute("data-blocked-directive"))
      .toBe("form-action");
    expect(navigationRequests).toBe(0);
    expect(
      await page
        .locator("iframe")
        .evaluate((el: HTMLIFrameElement) => el.contentDocument),
    ).toBeNull();
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 30000);
