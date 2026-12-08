import { expect, it } from "vitest";
import { buildPromptWithSelectionContext } from "./selectionContext";
import { terminalPaste } from "@shared/codexTerminal";
const rect = { x: 10, y: 20, width: 90, height: 40 };
const target = {
  selector: "#save",
  tagName: "button",
  role: "button",
  label: "Save contact",
  rect,
};
it("includes selectors, readable labels and geometry for selected elements and regions", () => {
  const prompt = buildPromptWithSelectionContext(
    "Make this blue",
    [target],
    [
      {
        id: "region",
        rect,
        relativeRect: rect,
        devicePixelRatio: 2,
        targets: [target],
      },
    ],
  );
  expect(prompt).toContain("Selected UI target:");
  expect(prompt).toContain("Selected pixel region:");
  expect(prompt).toContain("- selector: #save");
  expect(prompt).toContain("UI elements in this region:");
  expect(prompt).toContain("Save contact");
});
it("keeps multiline context in a native paste event and strips embedded terminal controls", () => {
  expect(terminalPaste("first\r\nsecond\x1b[201~\x03")).toBe(
    "\x1b[200~first\nsecond[201~\x1b[201~",
  );
});
