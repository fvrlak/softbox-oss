import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { makeFunctionReference } from "convex/server";
import { resetArguments } from "../src/shared/accountReset";
import { runAccountReset } from "../src/accountResetOperator";
import { validateRegistry } from "../src/deploymentEnvironment";
import { encryptSecret } from "../src/hosted/secrets";

async function main() {
  if (process.argv.slice(2).includes("--help")) {
    console.log(
      "pnpm account:reset -- --env <staging|production> --email <designated-test-email> [--delete-login] [--execute --confirm-email <exact-email>] [--daytona-key-stdin]",
    );
    return;
  }
  const args = process.argv.slice(2);
  const options = resetArguments(args);
  const { environment } = options;
  const registry = validateRegistry(
    JSON.parse(
      readFileSync("hosted/daytona/release-environments.json", "utf8"),
    ),
  );
  const config = parse(readFileSync(`.env.${environment}`));
  const prefix = `SOFTBOX_${environment.toUpperCase()}_`;
  for (const [key, value] of Object.entries(process.env))
    if (key.startsWith(prefix) && value !== undefined)
      config[key.slice(prefix.length)] = value;
  const target = registry[environment];
  const deployment = new URL(target.convexUrl).hostname.split(".")[0];
  const key = config.CONVEX_DEPLOY_KEY;
  if (
    config.SOFTBOX_ENVIRONMENT !== environment ||
    config.WORKOS_CLIENT_ID !== target.workosClientId ||
    !config.WORKOS_API_KEY ||
    !key ||
    !key.split("|")[0].endsWith(`:${deployment}`)
  )
    throw new Error(
      "Selected environment credentials do not match the checked-in deployment registry.",
    );
  // Do not load .env.local, use the CLI's ambient deployment, or deploy code.
  const [{ ConvexHttpClient }, { WorkOS }] = await Promise.all([
    import("convex/browser"),
    import("@workos-inc/node"),
  ]);
  const client = new ConvexHttpClient(target.convexUrl, { logger: false });
  (client as unknown as { setAdminAuth(key: string): void }).setAdminAuth(key);
  const workos = new WorkOS(config.WORKOS_API_KEY, {
    clientId: config.WORKOS_CLIENT_ID,
  });
  if (options.execute && options.daytonaKeyStdin && process.stdin.isTTY)
    throw new Error(
      "Pipe the Daytona key from a secret manager into stdin; interactive key entry is disabled to avoid echoing it.",
    );
  const replacementKey =
    options.execute && options.daytonaKeyStdin
      ? (await import("../src/hosted/connectionProviders")).validateKeyInput(
          readFileSync(0, "utf8"),
        )
      : undefined;
  if (replacementKey && !config.SOFTBOX_CONNECTION_ENCRYPTION_KEY)
    throw new Error(
      "The selected environment's connection encryption key is required for an override.",
    );
  await runAccountReset(args, {
    users: async (email) => {
      try {
        return await (
          await workos.userManagement.listUsers({ email, limit: 100 })
        ).autoPagination();
      } catch {
        throw new Error(
          "WorkOS user lookup failed. Check the selected environment's API key.",
        );
      }
    },
    deleteUser: async (ownerId, email) => {
      try {
        const user = await workos.userManagement.getUser(ownerId);
        if (user.email.toLowerCase() !== email)
          throw new Error("Identity changed");
        await workos.userManagement.deleteUser(ownerId);
      } catch {
        throw new Error(
          "WorkOS login deletion failed. The account remains locked; rerun the same command to resume.",
        );
      }
    },
    query: (name, input) =>
      client.query(makeFunctionReference<"query">(name), input),
    mutation: (name, input) =>
      client.mutation(makeFunctionReference<"mutation">(name), input),
    action: (name, input) =>
      client.action(makeFunctionReference<"action">(name), {
        ...input,
        ...(replacementKey
          ? {
              encryptedOverride: encryptSecret(
                replacementKey,
                config.SOFTBOX_CONNECTION_ENCRYPTION_KEY,
                {
                  environment,
                  ownerId: String(input.ownerId),
                  provider: "daytona",
                },
              ),
            }
          : {}),
      }),
    report: (value) => console.log(JSON.stringify(value, null, 2)),
  });
}

main().catch((error) => {
  // Provider errors are already replaced with static messages. Do not print
  // request objects, credential-bearing stack traces or entire SDK errors.
  console.error(
    error instanceof Error ? error.message : "Account reset failed.",
  );
  process.exitCode = 1;
});
