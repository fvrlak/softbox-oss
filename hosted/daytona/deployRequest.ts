import { environmentArgument } from "../../worker/src/deploymentEnvironment";
export function nativeDeploymentArguments(args: string[]): string[] {
  const branch = environmentArgument(args) === "staging" ? "staging" : "main";
  return ["push", "origin", `${branch}:${branch}`];
}
