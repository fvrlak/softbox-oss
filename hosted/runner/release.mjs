import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { ConvexHttpClient } from "convex/browser";
import {
  runnerReleaseSchema,
  signedReleaseSchema,
} from "../../worker/src/shared/runnerRelease.ts";
import { verifyProductionPromotion } from "../daytona/releasePolicy.ts";

const environment = process.env.SOFTBOX_RELEASE_ENVIRONMENT;
if (
  !["staging", "production"].includes(environment) ||
  process.env.GITHUB_REF !==
    (environment === "staging" ? "refs/heads/staging" : "refs/heads/main")
)
  throw new Error("Runner releases must use the matching staging/main branch.");
const version = process.env.SOFTBOX_RUNNER_VERSION;
const commit = process.env.GITHUB_SHA;
const path = ".softbox/runner-release.json";
const publicKey = createPublicKey(
  process.env.SOFTBOX_RUNNER_RELEASE_PUBLIC_KEY,
);
let signed;
if (environment === "staging" && !existsSync(path)) {
  const metadata = JSON.parse(
    await readFile(".softbox/runner-package/release.json", "utf8"),
  );
  if (metadata.version !== version)
    throw new Error("Package version mismatch.");
  const release = runnerReleaseSchema.parse({
    format: 1,
    version,
    commit,
    protocol: 1,
    metadataFormat: 1,
    controllerFormat: 1,
    architecture: "linux/amd64",
    runnerImage: `${process.env.RUNNER_IMAGE}@${process.env.RUNNER_DIGEST}`,
    toolchainImage: `${process.env.TOOLCHAIN_IMAGE}@${process.env.TOOLCHAIN_DIGEST}`,
    minimumFreeBytes: 2147483648,
    notes: await readFile(
      process.env.RELEASE_NOTES_FILE || "hosted/runner/RELEASE_NOTES.md",
      "utf8",
    ),
  });
  const privateKey = createPrivateKey(
    process.env.SOFTBOX_RUNNER_RELEASE_PRIVATE_KEY,
  );
  if (privateKey.asymmetricKeyType !== "ed25519")
    throw new Error("Use an Ed25519 signing key.");
  const payload = JSON.stringify(release);
  signed = {
    payload,
    signature: sign(null, Buffer.from(payload), privateKey).toString("base64"),
  };
} else {
  signed = signedReleaseSchema.parse(JSON.parse(await readFile(path, "utf8")));
  const release = runnerReleaseSchema.parse(JSON.parse(signed.payload));
  if (release.version !== version || release.commit !== commit)
    throw new Error("Promote the exact tested runner commit and version.");
}
if (environment === "production") {
  await verifyProductionPromotion(commit);
  const registry = JSON.parse(
    await readFile("hosted/daytona/release-environments.json", "utf8"),
  );
  const live = await fetch(`https://${registry.staging.domain}/release.json`, {
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });
  if (!live.ok || (await live.json()).commit !== commit)
    throw new Error("The exact runner commit must be live on staging.");
  const staging = new ConvexHttpClient(registry.staging.convexUrl);
  const staged = await staging.query("runnerUpdates:published", { version });
  if (
    !staged ||
    staged.payload !== signed.payload ||
    staged.signature !== signed.signature
  )
    throw new Error("Runner release must first be published on staging.");
}
if (
  publicKey.asymmetricKeyType !== "ed25519" ||
  !verify(
    null,
    Buffer.from(signed.payload),
    publicKey,
    Buffer.from(signed.signature, "base64"),
  )
)
  throw new Error("Release signing key does not match the pinned public key.");
await writeFile(path, JSON.stringify(signed));
// Runner machines have no registry credentials. Refuse advertisement until both
// artifacts are anonymously retrievable by their signed immutable digest.
for (const image of [
  JSON.parse(signed.payload).runnerImage,
  JSON.parse(signed.payload).toolchainImage,
]) {
  const [repository, digest] = image.slice("ghcr.io/".length).split("@");
  const tokenResponse = await fetch(
    `https://ghcr.io/token?service=ghcr.io&scope=${encodeURIComponent(`repository:${repository}:pull`)}`,
    { signal: AbortSignal.timeout(15000) },
  );
  if (!tokenResponse.ok)
    throw new Error(
      "Make the runner and toolchain GHCR packages public before advertising this release.",
    );
  const { token } = await tokenResponse.json();
  const manifest = await fetch(
    `https://ghcr.io/v2/${repository}/manifests/${digest}`,
    {
      method: "HEAD",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept:
          "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
      },
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    },
  );
  if (!manifest.ok || manifest.headers.get("docker-content-digest") !== digest)
    throw new Error(
      "The signed runner images are not publicly retrievable by digest.",
    );
}
// This only advertises a release; it does not deploy functions or update machines.
const registry = JSON.parse(
  await readFile("hosted/daytona/release-environments.json", "utf8"),
);
const deployment = new URL(registry[environment].convexUrl).hostname.split(
  ".",
)[0];
if (
  !["dev", "prod"].some((kind) =>
    process.env.CONVEX_DEPLOY_KEY?.startsWith(`${kind}:${deployment}|`),
  )
)
  throw new Error("Use the selected deployment-scoped Convex key.");
try {
  execFileSync(
    "pnpm",
    [
      "exec",
      "convex",
      "run",
      "--prod",
      "runnerUpdates:publish",
      JSON.stringify(signed),
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CONVEX_DEPLOYMENT: undefined },
    },
  );
} catch {
  throw new Error(
    "Runner publication failed; private provider output suppressed.",
  );
}
console.log(
  `Advertised runner ${version} on ${environment}. No machines were updated.`,
);
