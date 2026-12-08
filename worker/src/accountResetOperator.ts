import { resetArguments } from "./shared/accountReset";

type Target = { ownerId: string; email: string; environment: string };
export type ResetOperator = {
  users(email: string): Promise<{ id: string; email: string }[]>;
  deleteUser(ownerId: string, email: string): Promise<void>;
  query(name: string, args: Record<string, unknown>): Promise<any>;
  mutation(name: string, args: Record<string, unknown>): Promise<any>;
  action(name: string, args: Record<string, unknown>): Promise<any>;
  report(value: unknown): void;
};

export async function runAccountReset(args: string[], operator: ResetOperator) {
  const options = resetArguments(args);
  const users = (await operator.users(options.email)).filter(
    (u) => u.email.toLowerCase() === options.email,
  );
  if (users.length > 1)
    throw new Error("Multiple exact WorkOS matches. Reset blocked.");
  let ownerId = users[0]?.id;
  if (!ownerId) {
    const resets = await operator.query("accountReset:find", {
      email: options.email,
      environment: options.environment,
    });
    const pending = resets.filter((r: any) => r.phase !== "done");
    if (pending.length > 1)
      throw new Error("Multiple unfinished resets. Manual review required.");
    if (!pending.length) {
      operator.report({
        email: options.email,
        environment: options.environment,
        status: "No WorkOS account or unfinished reset exists.",
      });
      return;
    }
    if (!pending[0].deleteLogin)
      throw new Error(
        "The WorkOS user disappeared during a reset that retains the login.",
      );
    ownerId = pending[0].ownerId;
  }
  const target: Target = {
    ownerId,
    email: options.email,
    environment: options.environment,
  };
  const plan = await operator.query("accountReset:preview", target);
  operator.report({
    ...plan,
    deleteLogin: options.deleteLogin,
    dryRun: !options.execute,
  });
  if (!options.execute) return;
  if (plan.blockers?.length) throw new Error(plan.blockers.join(" "));
  const started = await operator.mutation("accountReset:begin", {
    ...target,
    fingerprint: plan.fingerprint ?? "",
    deleteLogin: options.deleteLogin,
  });
  if (started.phase === "done") {
    operator.report({ status: "Already purged", ...target });
    return;
  }
  if (started.phase === "external") {
    for (let i = 0; ; i++) {
      if (i >= 250)
        throw new Error(
          "External cleanup limit reached. Rerun the same command to resume.",
        );
      const step = await operator.action("accountResetProvider:next", target);
      operator.report(step);
      if (step.done) break;
    }
  }
  for (let i = 0; ; i++) {
    if (i >= 1000)
      throw new Error(
        "Cleanup batch limit reached. Rerun the same command to resume.",
      );
    const step = await operator.mutation("accountReset:clearBatch", target);
    operator.report(step);
    if (step.phase === "login") break;
  }
  if (options.deleteLogin && users.length)
    await operator.deleteUser(ownerId, options.email);
  await operator.mutation("accountReset:finish", target);
  operator.report({
    status: "Reset complete",
    ...target,
    loginDeleted: options.deleteLogin,
  });
}
