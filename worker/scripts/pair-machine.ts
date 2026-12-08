// Run on the selected machine for prepare/redeem/rotate. Run invite with an
// owner's WorkOS access token. No Convex deployment key is accepted or needed.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ConvexHttpClient } from "convex/browser";
import {
  calculateJwkThumbprint,
  exportJWK,
  exportPKCS8,
  generateKeyPair,
} from "jose";
import {
  MachineClient,
  newMachineToken,
  secretVerifier,
} from "../src/machines/client";
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    file: { type: "string" },
    request: { type: "string" },
    invitation: { type: "string" },
    url: { type: "string" },
    "owner-token-file": { type: "string" },
    provider: { type: "string" },
    fingerprint: { type: "string" },
    reference: { type: "string" },
    endpoint: { type: "string" },
    version: { type: "string", default: "1.0.0-phase1" },
  },
});
function required(name: keyof typeof values) {
  const value = values[name];
  if (!value) throw new Error(`Missing --${name}`);
  return value;
}
async function read(path: string) {
  return JSON.parse(await readFile(resolve(path), "utf8"));
}
async function create(path: string, value: unknown) {
  await mkdir(dirname(resolve(path)), { recursive: true, mode: 0o700 });
  await writeFile(resolve(path), JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
}
async function replace(path: string, value: unknown) {
  const temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  await create(temp, value);
  await rename(temp, path);
}
async function main() {
  const command = positionals[0];
  if (command === "prepare") {
    const keys = await generateKeyPair("RSA-OAEP-256", {
      modulusLength: 3072,
      extractable: true,
    });
    const publicKey = await exportJWK(keys.publicKey);
    const fingerprint = Buffer.from(
      await calculateJwkThumbprint(publicKey),
      "base64url",
    ).toString("hex");
    await create(required("file"), {
      token: newMachineToken(),
      privateKey: await exportPKCS8(keys.privateKey),
      publicKey,
      publicKeyFingerprint: fingerprint,
    });
    await create(required("request"), {
      publicKey,
      publicKeyFingerprint: fingerprint,
    });
    console.log(
      `Machine fingerprint: ${fingerprint}\nVerify this fingerprint with the owner before issuing an invitation.`,
    );
    return;
  }
  const url = required("url");
  if (command === "invite") {
    const client = new ConvexHttpClient(url);
    client.setAuth(
      (await readFile(required("owner-token-file"), "utf8")).trim(),
    );
    const request = await read(required("request"));
    if (request.publicKeyFingerprint !== required("fingerprint"))
      throw new Error("Machine fingerprint mismatch.");
    const code = randomBytes(32).toString("hex");
    const workspaceId = await client.mutation("machines:provision" as any, {});
    const invitation = await client.mutation("machines:beginPairing" as any, {
      codeHash: secretVerifier(code),
      publicKeyFingerprint: request.publicKeyFingerprint,
      provider: required("provider"),
      ...(values.reference ? { providerRef: values.reference } : {}),
      ...(values.endpoint ? { endpoint: values.endpoint } : {}),
    });
    await create(required("invitation"), {
      code,
      workspaceId,
      url,
      ...invitation,
    });
    console.log(
      "Owner workspace provisioned. Transfer the private invitation file to the verified machine; it expires in ten minutes.",
    );
    return;
  }
  const path = required("file");
  const saved = await read(path);
  if (command === "redeem") {
    const invitation = await read(required("invitation"));
    if (invitation.url !== url)
      throw new Error("Invitation deployment mismatch.");
    let identity;
    try {
      identity = await MachineClient.redeem(
        url,
        invitation.code,
        saved.token,
        saved.publicKeyFingerprint,
        required("version"),
      );
    } catch (error) {
      const connected = await new ConvexHttpClient(url).query(
        "machines:reconnect" as any,
        { token: saved.token, protocolVersion: 1 },
      );
      if (
        connected.workspaceId !== invitation.workspaceId ||
        connected.publicKeyFingerprint !== saved.publicKeyFingerprint
      )
        throw error;
      identity = { ...connected, token: saved.token };
    }
    await replace(path, { ...saved, ...identity, url });
    console.log(
      `Paired machine ${identity.machineId} with workspace ${identity.workspaceId}.`,
    );
  } else if (command === "rotate") {
    if (saved.url !== url || !saved.machineId)
      throw new Error("Paired deployment mismatch.");
    // Stage before the transaction. On a lost response, retry with the staged
    // credential to determine whether the server committed; neither secret is printed.
    const nextPath = `${path}.next`;
    let next: any;
    try {
      next = await read(nextPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      next = { ...saved, token: newMachineToken() };
      await create(nextPath, next);
    }
    if (
      next.url !== saved.url ||
      next.machineId !== saved.machineId ||
      next.workspaceId !== saved.workspaceId ||
      !/^sbm1\.[a-f0-9]{64}$/.test(next.token)
    )
      throw new Error("Staged credential identity mismatch.");
    const identity = {
      token: saved.token,
      machineId: saved.machineId,
      workspaceId: saved.workspaceId,
      protocolVersion: saved.protocolVersion,
    };
    try {
      await new MachineClient(url, identity).rotate(next.token);
    } catch (error) {
      const connected = await new ConvexHttpClient(url).query(
        "machines:reconnect" as any,
        { token: next.token, protocolVersion: identity.protocolVersion },
      );
      if (
        connected.machineId !== identity.machineId ||
        connected.workspaceId !== identity.workspaceId
      )
        throw error;
    }
    await rename(nextPath, path);
    console.log(
      "Machine credential rotated. Reload the runner credential before reconnecting.",
    );
  } else
    throw new Error(
      "Use prepare, invite, redeem or rotate. See hosted/runner/README.md.",
    );
}
main().catch(() => {
  console.error(
    "Pairing operation failed. Check authentication, invitation expiry, fingerprint, deployment and file permissions. Secrets were not printed.",
  );
  process.exitCode = 1;
});
