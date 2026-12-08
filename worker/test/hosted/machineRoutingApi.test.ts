// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { generateKeyPair, exportJWK, compactDecrypt } from "jose";
import handler from "../../../api/softbox";
import { keyFingerprint } from "../../src/shared/credentialEnvelope";
import { responseProof } from "../../src/machines/transport";
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
  forward: vi.fn(),
}));
vi.mock("../../src/hosted/workosSession.js", () => ({
  authenticate: async () => ({
    accessToken: "owner-jwt",
    user: { id: "alice" },
  }),
  authConfig: () => ({
    origin: "https://staging.softbox.ai",
    environment: "staging",
  }),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query = mocks.query;
    mutation = mocks.mutation;
  },
}));
vi.mock("../../src/machines/transport.js", async (importOriginal) => ({
  ...(await importOriginal<any>()),
  publicHttps: mocks.forward,
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it.each([
  "/__softbox/create-app",
  "/api/voice/command",
  "/api/features/github",
  "/__softbox/restart-runner",
])(
  "routes %s on a VPS without hosted AI keys and rejects an impostor response",
  async (path) => {
    vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "server");
    const key = await generateKeyPair("RSA-OAEP-256", { extractable: true });
    const publicKey = await exportJWK(key.publicKey);
    mocks.query.mockResolvedValue({
      workspace: { workspaceId: "workspace" },
      machine: {
        _id: "machine",
        provider: "vps",
        endpoint: "https://machine.example.com",
      },
      encryptedSecret: null,
    });
    mocks.mutation.mockResolvedValue({
      id: "grant",
      machineId: "machine",
      workspaceId: "workspace",
      publicKey: JSON.stringify(publicKey),
      fingerprint: await keyFingerprint(publicKey),
      expiresAt: Date.now() + 30000,
    });
    mocks.forward.mockImplementation(
      async (url, headers, method, encrypted) => {
        expect(url.href).toBe("https://machine.example.com/__softbox/request");
        expect(method).toBe("POST");
        expect(headers.Authorization).toBeUndefined();
        expect(encrypted).not.toContain("Sensitive app name");
        const opened = JSON.parse(
          new TextDecoder().decode(
            (await compactDecrypt(encrypted, key.privateKey)).plaintext,
          ),
        );
        expect(opened).toMatchObject({
          path,
          method: "POST",
          body: '{"name":"Sensitive app name"}',
        });
        const body = Buffer.from('{"ok":true}');
        return {
          status: 200,
          contentType: "application/json",
          body,
          proof: responseProof(opened.proof, 200, "application/json", body),
        };
      },
    );
    const request = async () => {
      let status = 0,
        output = "";
      const res = {
        setHeader() {},
        writeHead(code: number) {
          status = code;
          return res;
        },
        end(body: string | Buffer) {
          output = String(body);
        },
      };
      await handler(
        {
          method: "POST",
          url: path,
          headers: {
            origin: "https://staging.softbox.ai",
            "content-type": "application/json",
          },
          body: { name: "Sensitive app name" },
        } as any,
        res as any,
      );
      return { status, output };
    };
    expect(await request()).toEqual({ status: 200, output: '{"ok":true}' });
    mocks.forward.mockResolvedValueOnce({
      status: 200,
      contentType: "application/json",
      body: Buffer.from('{"ok":true}'),
      proof: "0".repeat(64),
    });
    expect((await request()).status).toBe(503);
  },
);
