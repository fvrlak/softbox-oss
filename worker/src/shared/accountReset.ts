// Explicit operator-maintained test identities. Never infer permission from an
// email prefix, a Google alias, or the absence of an organization membership.
export const testAccounts = {
  staging: ["test-account@example.invalid"],
  production: ["test-account@example.invalid"],
} as const;

export function assertTestAccount(environment: string, email: string) {
  if (environment !== "staging" && environment !== "production")
    throw new Error("Select --env staging or --env production.");
  if (!(testAccounts[environment] as readonly string[]).includes(email))
    throw new Error("This exact email is not a designated test account.");
}

export function resetArguments(input: string[]) {
  const args = input.filter((arg) => arg !== "--");
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (["--execute", "--delete-login", "--daytona-key-stdin"].includes(arg)) {
      if (flags.has(arg)) throw new Error(`Duplicate argument: ${arg}`);
      flags.add(arg);
    } else if (["--env", "--email", "--confirm-email"].includes(arg)) {
      if (
        values[arg] !== undefined ||
        !args[i + 1] ||
        args[i + 1].startsWith("--")
      )
        throw new Error(`Missing or duplicate value: ${arg}`);
      values[arg] = args[++i];
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  const environment = values["--env"] ?? "";
  const email = (values["--email"] ?? "").trim().toLowerCase();
  assertTestAccount(environment, email);
  const execute = flags.has("--execute");
  if (execute && values["--confirm-email"] !== email)
    throw new Error(
      "Execution requires --confirm-email with the exact target email.",
    );
  return {
    environment: environment as "staging" | "production",
    email,
    execute,
    deleteLogin: flags.has("--delete-login"),
    daytonaKeyStdin: flags.has("--daytona-key-stdin"),
  };
}

export const resetTables = [
  "agentActivityChunks",
  "agentActivities",
  "pipelineStages",
  "pipelineRuns",
  "runtimeErrors",
  "appFiles",
  "versions",
  "jobs",
  "boxes",
  "shellSelections",
  "artifactPurgeTasks",
  "starterInstalls",
  "apps",
  "machineRequests",
  "machineCredentialHistory",
  "machinePairings",
  "credentialSetups",
  "operationalUsage",
  "vpsSetups",
  "daytonaSetups",
  "connections",
  "machines",
  "workspaces",
] as const;
