import { expect, it } from "vitest";
import { sourceChangeDetail } from "../src/sourceChangeDetail";
it("shows additions, deletions, and missing newline differences", () => {
  expect(sourceChangeDetail("a.ts", undefined, "first\nsecond\n")).toBe(
    "--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1,2 @@\n+first\n+second\n",
  );
  expect(sourceChangeDetail("a.ts", "first\n", undefined)).toContain(
    "@@ -1,1 +0,0 @@\n-first",
  );
  expect(sourceChangeDetail("a.ts", "first", "first\n")).toContain(
    "-first\n\\ No newline at end of file\n+first",
  );
});
it("keeps context around every changed line in a single hunk", () => {
  expect(
    sourceChangeDetail("a.ts", "one\ntwo\nthree\nfour\n", "one\n2\nthree\n4\n"),
  ).toBe(
    "--- a/a.ts\n+++ b/a.ts\n@@ -1,4 +1,4 @@\n one\n-two\n-three\n-four\n+2\n+three\n+4\n",
  );
});
