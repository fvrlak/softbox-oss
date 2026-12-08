import type { LiveManifest } from "@shared/manifest";
import { fetchArtifact } from "./artifactFetch";
import { frameInspectionScript, registerFrameInspection } from "./runtimeInspection";
import {
  liveAppStateSchema,
  type LiveAppState,
  type RuntimeErrorPayload,
} from "@shared/liveApp";

export function frameDocument(origin: string) {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:; media-src blob: data:; connect-src blob:; base-uri 'none'; form-action 'none'">
<style>html,body,#root{margin:0;width:100%;height:100%;min-height:100%;box-sizing:border-box}body{overflow:auto;overscroll-behavior:contain}</style></head>
<body><div id="root" data-softbox-app-root="true"></div><script>
const shellOrigin = ${JSON.stringify(origin).replaceAll("<", "\\u003c")};
window.addEventListener('message', async function initialize(event) {
  if (event.source !== parent || event.origin !== shellOrigin || event.data?.type !== 'mount' || !event.ports[0]) return;
  window.removeEventListener('message', initialize);
  const port = event.ports[0], input = event.data;
  const send = (type, value = {}) => port.postMessage({ protocol: 1, appId: input.appId, versionId: input.versionId, type, ...value });
  const errors = error => send('error', { message: String(error?.message || error).slice(0,4000) });
  window.addEventListener('error', event => errors(event.error || event.message));
  window.addEventListener('unhandledrejection', event => errors(event.reason));
  const pending = new Map(); let requestId = 0;
  ${frameInspectionScript}
  port.onmessage = event => { const data = event.data;
    if (data.type === 'inspect') setInspection(data.mode);
    else if (data.type === 'inspect-targets' && Array.isArray(data.selectors)) {inspectSelectors=data.selectors.filter(s=>typeof s==='string' && s.length<=1500).slice(0,50);inspectRefresh();}
    else if (data.type === 'response') { const cb = pending.get(data.id); if (cb) { pending.delete(data.id); clearTimeout(cb.timer); data.error ? cb.reject(new Error(data.error)) : cb.resolve(new Response(data.body, {status:data.status,headers:{'Content-Type':'application/json'}})); } } };
  try {
    const mapping = {}, urls = [];
    const blob = (body, type) => { const url = URL.createObjectURL(new Blob([body], {type})); urls.push(url); return url; };
    for (const asset of input.assets) if (!/javascript|css/.test(asset.contentType)) mapping[asset.url] = blob(asset.body, asset.contentType);
    const rewrite = text => { for (const [from,to] of Object.entries(mapping)) text = text.split(from).join(to); for (const asset of input.assets) if (/javascript/.test(asset.contentType) && asset.url.startsWith('/')) text = text.split(asset.url).join(new URL(asset.url,shellOrigin).href); return text; };
    for (const asset of input.assets) if (/css/.test(asset.contentType)) mapping[asset.url] = blob(rewrite(new TextDecoder().decode(asset.body)), asset.contentType);
    const imports = {};
    for (const asset of input.assets) if (/javascript/.test(asset.contentType)) {
      const url = blob(rewrite(new TextDecoder().decode(asset.body)), 'text/javascript');
      imports[new URL(asset.url, shellOrigin).href] = url; imports[asset.url] = url;
    }
    const map = document.createElement('script'); map.type = 'importmap'; map.textContent = JSON.stringify({imports}); document.head.appendChild(map);
    for (const href of input.cssUrls) { const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = mapping[href]; document.head.appendChild(link); }
    const module = await import(imports[input.entryUrl] || imports[new URL(input.entryUrl,shellOrigin).href]);
    if (typeof module.mount !== 'function' || typeof module.unmount !== 'function') throw new Error('Missing mount/unmount exports');
    await module.mount({ root: document.getElementById('root'), initialState: input.initialState,
      publishState: state => send('state', {state}), reportHealthy: () => send('healthy'), reportError: errors,
      api: input.backend ? {request: (path, init = {}) => new Promise((resolve,reject) => {
        const id = ++requestId; const timer = setTimeout(() => {pending.delete(id); reject(new Error('App API timed out'));}, 22000);
        pending.set(id,{resolve,reject,timer}); send('request',{id,path,method:init.method || 'GET',body:init.body});
      })} : undefined });
    send('mounted');
  } catch (error) { errors(error); send('mount-failed'); }
});
</script></body></html>`;
}

export function validFrameMessage(data: any, appId: string, versionId: string) {
  return (
    data &&
    typeof data === "object" &&
    data.protocol === 1 &&
    data.appId === appId &&
    data.versionId === versionId &&
    [
      "state",
      "healthy",
      "error",
      "request",
      "mounted",
      "mount-failed",
      "inspection",
    ].includes(data.type)
  );
}

export async function isolatedFrame(args: {
  layer: HTMLDivElement;
  versionId: string;
  manifest: LiveManifest;
  preview?: boolean;
  initialState: LiveAppState;
  publishState(state: LiveAppState): void;
  reportHealthy(): void;
  reportError(error: RuntimeErrorPayload): void;
}) {
  const { manifest, versionId, layer } = args;
  if (!manifest.assets?.length)
    throw new Error(
      "Rebuild this app explicitly for the isolated frame contract.",
    );
  const base = new URL(manifest.chunkBaseUrl, location.href);
  if (
    base.origin !== location.origin ||
    base.pathname !== `/artifacts/apps/${manifest.appId}/shared/`
  )
    throw new Error("Invalid artifact scope");
  let total = 0;
  const assets: { url: string; contentType: string; body: ArrayBuffer }[] = [];
  for (const asset of manifest.assets) {
    const url = new URL(asset.url, location.href);
    if (
      url.origin !== base.origin ||
      !url.pathname.startsWith(base.pathname) ||
      !/^[A-Za-z0-9_.-]+$/.test(url.pathname.slice(base.pathname.length)) ||
      url.search ||
      url.hash
    )
      throw new Error("Invalid app asset");
    const response = await fetchArtifact(url, {
      credentials: "same-origin",
      redirect: "error",
      signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) throw new Error("App asset unavailable");
    const body = await response.arrayBuffer();
    total += body.byteLength;
    if (body.byteLength > 4_000_000 || total > 16_000_000)
      throw new Error("App assets exceed frame limit");
    assets.push({ ...asset, body });
  }
  if (
    ![manifest.entryUrl, ...manifest.cssUrls].every((url) =>
      assets.some((asset) => asset.url === url),
    )
  )
    throw new Error("Manifest asset missing");
  const frame = document.createElement("iframe");
  frame.className = "runtime-frame";
  frame.dataset.softboxRuntimeFrame = "true";
  frame.title = "Softbox app";
  // Let submit events reach app handlers (including native input validation).
  // CSP form-action 'none' still forbids direct navigation/submission; apps
  // save through the version-bound message bridge. Keep the origin opaque.
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.setAttribute(
    "allow",
    "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; usb 'none'",
  );
  frame.referrerPolicy = "no-referrer";
  frame.style.height = "100%";
  const channel = new MessageChannel();
  const inspection = registerFrameInspection(frame, channel.port1);
  let closed = false,
    count = 0,
    windowAt = Date.now(),
    outstanding = 0,
    mountError = "App failed to mount";
  const unmount = async () => {
    closed = true;
    inspection.close();
    channel.port1.close();
    frame.remove();
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("App mount timed out")),
        20000,
      );
      channel.port1.onmessage = async (event) => {
        const data = event.data;
        if (closed || !validFrameMessage(data, manifest.appId, versionId))
          return;
        if (Date.now() - windowAt >= 1000) {
          count = 0;
          windowAt = Date.now();
        }
        if (++count > 64) return;
        try {
          if (data.type === "inspection") inspection.receive(data);
          if (data.type === "mounted") {
            clearTimeout(timer);
            resolve();
          }
          if (data.type === "mount-failed") {
            clearTimeout(timer);
            reject(new Error(mountError));
          }
          if (data.type === "healthy") args.reportHealthy();
          if (
            data.type === "state" &&
            JSON.stringify(data.state).length <= 16000
          )
            args.publishState(liveAppStateSchema.parse(data.state));
          if (data.type === "error" && typeof data.message === "string") {
            mountError = data.message.slice(0, 4000);
            args.reportError({ message: mountError });
          }
          if (data.type === "request" && manifest.backend) {
            if (
              !Number.isSafeInteger(data.id) ||
              typeof data.path !== "string" ||
              !/^\/api\/[a-z0-9/-]+$/.test(data.path) ||
              !["GET", "POST"].includes(data.method) ||
              (data.body !== undefined &&
                (typeof data.body !== "string" || data.body.length > 12000)) ||
              outstanding >= 8
            )
              throw new Error("Invalid app API request");
            outstanding++;
            try {
              const response = await fetch(
                `/__softbox/app-backend/${encodeURIComponent(manifest.appId)}/${encodeURIComponent(versionId)}/${args.preview ? "preview" : "live"}${data.path}`,
                {
                  method: data.method,
                  body: data.method === "POST" ? data.body : undefined,
                  headers: { "Content-Type": "application/json" },
                  credentials: "same-origin",
                  redirect: "error",
                  signal: AbortSignal.timeout(20000),
                },
              );
              const body = await response.text();
              if (body.length > 1_000_000)
                throw new Error("App response too large");
              if (!closed)
                channel.port1.postMessage({
                  type: "response",
                  id: data.id,
                  status: response.status,
                  body,
                });
            } finally {
              outstanding--;
            }
          }
        } catch {
          if (data.type === "request" && !closed)
            channel.port1.postMessage({
              type: "response",
              id: data.id,
              error: "App request failed",
            });
        }
      };
      frame.addEventListener(
        "load",
        () =>
          frame.contentWindow?.postMessage(
            {
              type: "mount",
              appId: manifest.appId,
              versionId,
              assets,
              entryUrl: manifest.entryUrl,
              cssUrls: manifest.cssUrls,
              initialState: args.initialState,
              backend: Boolean(manifest.backend),
            },
            "*",
            [channel.port2],
          ),
        { once: true },
      );
      frame.srcdoc = frameDocument(location.origin);
      layer.replaceChildren(frame);
    });
    return { versionId, layer, frame, unmount };
  } catch (error) {
    await unmount();
    throw error;
  }
}
