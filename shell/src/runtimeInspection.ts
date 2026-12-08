import { z } from "zod";

const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
const rect = z
  .object({
    x: coordinate,
    y: coordinate,
    width: coordinate.nonnegative(),
    height: coordinate.nonnegative(),
  })
  .strict();
const target = z
  .object({
    selector: z.string().min(1).max(1500),
    tagName: z.string().max(40),
    role: z.string().max(120).nullable(),
    label: z.string().max(120).nullable(),
    rect,
  })
  .strict();
export const inspectionEventSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("hover"), target: target.nullable() }),
  z.object({ action: z.literal("target"), target }),
  z.object({ action: z.literal("refresh"), targets: z.array(target).max(50) }),
  z.object({ action: z.literal("draft"), rect: rect.nullable() }),
  z.object({ action: z.literal("region"), rect, targets: z.array(target).max(12).optional() }),
  z.object({ action: z.literal("cancel") }),
]);
export type InspectionEvent = z.infer<typeof inspectionEventSchema>;
type Mode = "elements" | "pixels" | null;
type Bridge = {
  port: MessagePort;
  listener?: (event: InspectionEvent) => void;
};
const bridges = new WeakMap<HTMLIFrameElement, Bridge>();

export function registerFrameInspection(
  frame: HTMLIFrameElement,
  port: MessagePort,
) {
  const bridge: Bridge = { port };
  bridges.set(frame, bridge);
  return {
    receive(data: unknown) {
      const result = inspectionEventSchema.safeParse(data);
      if (result.success) bridge.listener?.(result.data);
    },
    close() {
      bridges.delete(frame);
      bridge.listener = undefined;
    },
  };
}

export function inspectRuntimeFrame(
  frame: HTMLIFrameElement,
  mode: Mode,
  listener: (event: InspectionEvent) => void,
) {
  const bridge = bridges.get(frame);
  if (!bridge) return () => {};
  bridge.listener = listener;
  bridge.port.postMessage({ type: "inspect", mode });
  return () => {
    if (bridge.listener !== listener) return;
    bridge.listener = undefined;
    bridge.port.postMessage({ type: "inspect", mode: null });
  };
}

export function refreshFrameInspection(
  frame: HTMLIFrameElement,
  selectors: string[],
) {
  bridges
    .get(frame)
    ?.port.postMessage({
      type: "inspect-targets",
      selectors: selectors.slice(0, 50),
    });
}

// Runs inside the opaque app frame. Only the already scoped MessagePort carries
// commands and bounded inspection results; the app never gets shell DOM access.
export const frameInspectionScript = String.raw`
  let inspectMode = null, inspectStart = null, inspectSelectors = [], inspectHoverPending = false, inspectHoverAt = 0;
  const inspectRoot = document.getElementById('root');
  const inspectStyle = document.createElement('style');
  inspectStyle.textContent = 'html[data-softbox-inspecting] *, html[data-softbox-inspecting]{cursor:crosshair!important;user-select:none!important;touch-action:none!important}';
  document.head.appendChild(inspectStyle);
  const inspectRect = r => ({x:r.x,y:r.y,width:r.width,height:r.height});
  const inspectLabel = element => {
    const value = element.getAttribute('aria-label') || element.getAttribute('title') || element.innerText || element.textContent || '';
    return value.replace(/\s+/g,' ').trim().slice(0,120) || null;
  };
  const inspectSelector = element => {
    const parts = []; let current = element;
    while (current && current !== inspectRoot) {
      const tag = current.tagName.toLowerCase(); let segment;
      if (current.id) segment = '#' + CSS.escape(current.id);
      else if (current.getAttribute('data-testid')) segment = '[data-testid="' + CSS.escape(current.getAttribute('data-testid')) + '"]';
      else {
        const siblings = current.parentElement ? [...current.parentElement.children].filter(e => e.tagName === current.tagName) : [];
        segment = tag + (siblings.length > 1 ? ':nth-of-type(' + (siblings.indexOf(current)+1) + ')' : '');
      }
      parts.unshift(segment);
      if (segment.startsWith('#') || segment.startsWith('[data-testid')) return parts.join(' > ');
      current = current.parentElement;
    }
    parts.unshift('[data-softbox-app-root="true"]');
    return parts.join(' > ');
  };
  const inspectTarget = element => ({
    selector:inspectSelector(element), tagName:element.tagName.toLowerCase(),
    role:element.getAttribute('role') || ({button:'button',a:'link',input:'textbox',textarea:'textbox',select:'combobox'}[element.tagName.toLowerCase()]) || null,
    label:inspectLabel(element), rect:inspectRect(element.getBoundingClientRect())
  });
  const inspectElement = event => event.target instanceof Element && inspectRoot.contains(event.target) ? event.target : null;
  const inspectSend = (action, value = {}) => send('inspection', {action,...value});
  const inspectRefresh = () => {
    if (!inspectSelectors.length && !inspectMode) return;
    const targets = [];
    for (const selector of inspectSelectors) { try { const element = inspectRoot.querySelector(selector); if (element) targets.push(inspectTarget(element)); } catch {} }
    inspectSend('refresh',{targets});
    if (inspectMode === 'elements') inspectSend('hover',{target:null});
  };
  const setInspection = mode => {
    inspectMode = ['elements','pixels'].includes(mode) ? mode : null;
    inspectStart = null;
    if (inspectMode) document.documentElement.dataset.softboxInspecting = inspectMode;
    else delete document.documentElement.dataset.softboxInspecting;
  };
  const inspectPoint = event => ({x:Math.max(0,Math.min(innerWidth,event.clientX)),y:Math.max(0,Math.min(innerHeight,event.clientY))});
  const inspectDrag = event => {
    const point = inspectPoint(event);
    return {x:Math.min(inspectStart.x,point.x),y:Math.min(inspectStart.y,point.y),width:Math.abs(point.x-inspectStart.x),height:Math.abs(point.y-inspectStart.y)};
  };
  const inspectRegionTargets = rect => [...inspectRoot.querySelectorAll('*')].slice(0,2000)
    .filter(element => inspectLabel(element) && (element.childElementCount === 0 || element.matches('button,a,input,textarea,select,[aria-label],[data-testid]')))
    .map(inspectTarget)
    .filter(target => target.rect.width > 0 && target.rect.height > 0 && target.rect.x < rect.x+rect.width && target.rect.x+target.rect.width > rect.x && target.rect.y < rect.y+rect.height && target.rect.y+target.rect.height > rect.y)
    .sort((a,b) => a.rect.width*a.rect.height - b.rect.width*b.rect.height).slice(0,12);
  document.addEventListener('pointerdown', event => {
    if (!inspectMode || event.button !== 0 || !inspectElement(event)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (inspectMode === 'elements') inspectSend('target',{target:inspectTarget(inspectElement(event))});
    else { inspectStart = inspectPoint(event); try { inspectRoot.setPointerCapture(event.pointerId); } catch {} inspectSend('draft',{rect:inspectDrag(event)}); }
  },true);
  document.addEventListener('pointermove', event => {
    if (!inspectMode) return;
    if (inspectMode === 'pixels' && inspectStart) { event.preventDefault(); event.stopImmediatePropagation(); }
    if (inspectHoverPending) return;
    if (performance.now() - inspectHoverAt < 32) return;
    inspectHoverAt = performance.now();
    inspectHoverPending = true;
    requestAnimationFrame(() => {
      inspectHoverPending = false;
      if (inspectMode === 'elements') { const element = inspectElement(event); inspectSend('hover',{target:element ? inspectTarget(element) : null}); }
      else if (inspectMode === 'pixels' && inspectStart) inspectSend('draft',{rect:inspectDrag(event)});
    });
  },true);
  document.addEventListener('pointerup', event => {
    if (!inspectMode) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (inspectMode === 'pixels' && inspectStart) { const rect=inspectDrag(event); inspectSend('region',{rect,targets:inspectRegionTargets(rect)}); inspectStart = null; inspectSend('draft',{rect:null}); }
  },true);
  document.addEventListener('click', event => { if (inspectMode) {event.preventDefault();event.stopImmediatePropagation();} },true);
  document.addEventListener('pointercancel', () => {inspectStart=null; if(inspectMode)inspectSend('draft',{rect:null});},true);
  document.addEventListener('pointerleave', () => {if(inspectMode === 'elements')inspectSend('hover',{target:null});},true);
  document.addEventListener('keydown', event => { if (inspectMode && event.key === 'Escape') {event.preventDefault();event.stopImmediatePropagation();setInspection(null);inspectSend('cancel');} },true);
  document.addEventListener('scroll', inspectRefresh, {capture:true,passive:true});
  window.addEventListener('resize', inspectRefresh);
`;
