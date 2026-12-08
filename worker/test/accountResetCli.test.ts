import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("loads the real operator entry point without touching credentials or a deployment", () => {
  const output = execFileSync("pnpm", ["account:reset", "--", "--help"], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 30000,
  });
  expect(output).toContain("--confirm-email");
  expect(output).toContain("--delete-login");
}, 40000);
