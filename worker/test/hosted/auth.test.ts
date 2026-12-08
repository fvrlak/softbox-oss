import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { encryptSecret, decryptSecret } from "../../src/hosted/secrets";
import { cleanAgentEnvironment } from "../../src/harnesses/environment";

afterEach(() => vi.unstubAllEnvs());
describe("hosted connection boundaries", () => {
  it("binds encrypted credentials to the user, provider and environment", () => {
    const key = randomBytes(32).toString("base64");
    const context = {
      environment: "staging",
      ownerId: "alice",
      provider: "openai",
    };
    const envelope = encryptSecret("sk-private-credential", key, context);
    expect(envelope).not.toContain("sk-private-credential");
    expect(decryptSecret(envelope, key, context)).toBe("sk-private-credential");
    for (const changed of [
      { ownerId: "bob" },
      { environment: "production" },
      { provider: "daytona" },
    ])
      expect(() =>
        decryptSecret(envelope, key, { ...context, ...changed }),
      ).toThrow("cannot be decrypted");
    expect(() =>
      decryptSecret(envelope, randomBytes(32).toString("base64"), context),
    ).toThrow();
    expect(encryptSecret("sk-private-credential", key, context)).not.toBe(
      envelope,
    );
  });
  it("does not inherit provider credentials, cached auth paths or operator secrets", () => {
    expect(
      cleanAgentEnvironment({
        PATH: "/bin",
        HOME: "/home/user",
        OPENAI_API_KEY: "secret",
        CODEX_API_KEY: "secret",
        OPENAI_BASE_URL: "https://other-provider",
        CODEX_HOME: "/oauth",
        WORKOS_API_KEY: "secret",
        SOFTBOX_RUNTIME_TOKEN: "secret",
        DAYTONA_API_KEY: "secret",
      }),
    ).toEqual({ PATH: "/bin", HOME: "/home/user" });
  });
});
