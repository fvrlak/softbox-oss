export type InspectRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type InspectTarget = {
  selector: string;
  tagName: string;
  role: string | null;
  label: string | null;
  rect: InspectRect;
};
export type InspectRegion = {
  id: string;
  rect: InspectRect;
  relativeRect: InspectRect;
  devicePixelRatio: number;
  targets?: InspectTarget[];
};
const bounds = (rect: InspectRect) =>
  `x=${Math.round(rect.x)}, y=${Math.round(rect.y)}, w=${Math.round(rect.width)}, h=${Math.round(rect.height)}`;
function describeTarget(target: InspectTarget) {
  return [
    `- selector: ${target.selector}`,
    `- tag: ${target.tagName}`,
    ...(target.role ? [`- role: ${target.role}`] : []),
    ...(target.label ? [`- text: ${target.label}`] : []),
    `- bounds: ${bounds(target.rect)}`,
  ];
}
export function buildPromptWithSelectionContext(
  prompt: string,
  targets: InspectTarget[],
  regions: InspectRegion[],
) {
  const lines = [prompt.trim()];
  if (targets.length) {
    lines.push(
      "",
      targets.length === 1 ? "Selected UI target:" : "Selected UI targets:",
    );
    targets.forEach((target, index) => {
      if (targets.length > 1) lines.push(`Target ${index + 1}:`);
      lines.push(...describeTarget(target), "");
    });
  }
  if (regions.length) {
    lines.push(
      "",
      regions.length === 1
        ? "Selected pixel region:"
        : "Selected pixel regions:",
    );
    regions.forEach((region, index) => {
      if (regions.length > 1) lines.push(`Region ${index + 1}:`);
      lines.push(
        `- viewport bounds (css px): ${bounds(region.rect)}`,
        `- app-local bounds (css px): ${bounds(region.relativeRect)}`,
        `- devicePixelRatio: ${region.devicePixelRatio}`,
      );
      if (region.targets?.length) {
        lines.push("UI elements in this region:");
        for (const target of region.targets)
          lines.push(...describeTarget(target));
      }
    });
  }
  return lines.join("\n").trim();
}
