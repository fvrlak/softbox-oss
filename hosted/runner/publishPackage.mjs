import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, rm, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";

// Build a fresh allowlisted context. Never archive a local Docker/npm workspace.
const context = ".softbox/onboarding-package";
await rm(context, { recursive: true, force: true });
execFileSync(process.execPath, ["hosted/runner/package.mjs", context], { stdio: "inherit" });
await copyFile("hosted/runner/bootstrap.sh", `${context}/bootstrap.sh`);
const archive = execFileSync("tar", ["-czf", "-", "-C", context, "."], { maxBuffer: 8 * 1024 * 1024 });
const sha256 = createHash("sha256").update(archive).digest("hex");
const output = process.argv[2] ?? "dist-shell/runner";
await mkdir(output, { recursive: true });
const file = `${sha256}.tgz`;
await writeFile(`${output}/${file}`, archive);
await writeFile(`${output}/package.json`, JSON.stringify({ format: 1, sha256, file }));
console.log(`Published runner package ${sha256} (${archive.length} bytes)`);
