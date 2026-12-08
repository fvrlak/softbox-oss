import { FeatureConnectionError, FeatureStore } from "../features/store";
import { readRunnerConfig } from "../runner/config";
/** Feature authentication is separate from harness login; never read cloud AI secrets. */
export async function imageApiKey(): Promise<string> {
  if (process.env.SOFTBOX_RUNNER_CONFIG)
    return new FeatureStore((await readRunnerConfig()).root).key("images");
  if (
    !process.env.SOFTBOX_ENVIRONMENT &&
    !process.env.SOFTBOX_RUNNER_CONFIG &&
    process.env.OPENAI_API_KEY
  )
    return process.env.OPENAI_API_KEY;
  throw new FeatureConnectionError(
    "Machine-local image connections are not configured. Codex sign-in does not grant Images API access.",
  );
}
