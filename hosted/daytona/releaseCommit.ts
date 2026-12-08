import { execFileSync } from "node:child_process";

export function releaseCommit(value: string) {
  if (!/^[a-f0-9]{40}$/.test(value))
    throw new Error("A full commit SHA is required.");
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  if (value !== head)
    throw new Error("Checkout does not match the requested commit.");
  return value;
}
