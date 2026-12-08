// A single-hunk unified diff preserves all edits without shelling out.
export function sourceChangeDetail(
  path: string,
  before?: string,
  after?: string,
): string {
  const lines = (text?: string): string[] =>
    text?.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const oldLines = lines(before);
  const newLines = lines(after);
  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  )
    start++;
  let end = 0;
  while (
    end < oldLines.length - start &&
    end < newLines.length - start &&
    oldLines[oldLines.length - 1 - end] === newLines[newLines.length - 1 - end]
  )
    end++;
  const contextStart = Math.max(0, start - 3);
  const oldEnd = Math.min(oldLines.length, oldLines.length - end + 3);
  const newEnd = Math.min(newLines.length, newLines.length - end + 3);
  const render = (values: string[], prefix: string) =>
    values.flatMap((line) =>
      line.endsWith("\n")
        ? [`${prefix}${line.slice(0, -1)}`]
        : [`${prefix}${line}`, "\\ No newline at end of file"],
    );
  return (
    [
      `--- ${before === undefined ? "/dev/null" : `a/${path}`}`,
      `+++ ${after === undefined ? "/dev/null" : `b/${path}`}`,
      `@@ -${oldLines.length ? contextStart + 1 : 0},${oldEnd - contextStart} +${newLines.length ? contextStart + 1 : 0},${newEnd - contextStart} @@`,
      ...render(oldLines.slice(contextStart, start), " "),
      ...render(oldLines.slice(start, oldLines.length - end), "-"),
      ...render(newLines.slice(start, newLines.length - end), "+"),
      ...render(oldLines.slice(oldLines.length - end, oldEnd), " "),
    ].join("\n") + "\n"
  );
}
