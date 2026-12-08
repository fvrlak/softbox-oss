// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { imageApiKey } from "../../src/hosted/imageCredentials";
import { encryptSecret } from "../../src/hosted/secrets";
const query = vi.hoisted(() => vi.fn());
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = query;
  },
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
it("does not read hosted secrets or fall back to an operator key", async () => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
  vi.stubEnv("OPENAI_API_KEY", "operator-secret");
  await expect(imageApiKey()).rejects.toThrow("Machine-local image connections");
  expect(query).not.toHaveBeenCalled();
});
it("only uses an environment key for local development", async () => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "");
  vi.stubEnv("OPENAI_API_KEY", "local-key");
  expect(await imageApiKey()).toBe("local-key");
  expect(query).not.toHaveBeenCalled();
  vi.stubEnv("OPENAI_API_KEY", "");
  await expect(imageApiKey()).rejects.toThrow("Machine-local image connections");
});
