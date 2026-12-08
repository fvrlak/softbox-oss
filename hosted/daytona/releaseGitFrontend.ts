import type {
  DeploymentEnvironment,
  EnvironmentName,
} from "../../worker/src/deploymentEnvironment";
import { isReleaseManifest } from "./stagingPlan";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function gitDeploymentRequest(
  target: DeploymentEnvironment,
  environment: EnvironmentName,
  commit: string,
  repositoryId: string,
) {
  if (
    !/^[a-f0-9]{40}$/.test(commit) ||
    !/^\d+$/.test(repositoryId) ||
    !target.vercelProjectId
  )
    throw new Error(
      "Explicit project, repository and full commit SHA required.",
    );
  return {
    name: "softbox",
    project: target.vercelProjectId,
    gitSource: {
      type: "github",
      repoId: repositoryId,
      ref: environment === "production" ? "main" : "staging",
      sha: commit,
    },
    ...(environment === "production" ? { target: "production" } : {}),
    meta: { softboxReleaseSha: commit },
  };
}

export function assertGitDeployment(
  deployment: any,
  target: DeploymentEnvironment,
  environment: EnvironmentName,
  commit: string,
) {
  const branch = environment === "production" ? "main" : "staging";
  if (
    (deployment.projectId ?? deployment.project?.id) !==
      target.vercelProjectId ||
    (deployment.gitSource?.sha ?? deployment.meta?.githubCommitSha) !==
      commit ||
    deployment.meta?.githubCommitRef !== branch ||
    (environment === "production"
      ? deployment.target !== "production"
      : deployment.target === "production")
  )
    throw new Error(
      "Vercel deployment does not match release project, branch, environment and commit.",
    );
}

/** Prepare rollback metadata now; start the native Git build only after backend health. */
export function gitFrontend(
  target: DeploymentEnvironment,
  environment: EnvironmentName,
  commit: string,
) {
  const token = process.env.VERCEL_TOKEN;
  const team = process.env.VERCEL_ORG_ID;
  const repositoryId = process.env.GITHUB_REPOSITORY_ID;
  if (!token || !team || !repositoryId)
    throw new Error(
      "Vercel credentials and GitHub repository ID are required.",
    );
  const request = gitDeploymentRequest(
    target,
    environment,
    commit,
    repositoryId,
  );
  async function api(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<any> {
    const url = new URL(`https://api.vercel.com${path}`);
    url.searchParams.set("teamId", team!);
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok)
      throw new Error(
        `Vercel ${method} ${path} failed (HTTP ${response.status}).`,
      );
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  async function health(origin: string, expectedCommit = commit) {
    for (let attempt = 0; attempt < 15; attempt++) {
      const response = await fetch(`${origin}/release.json`, {
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      const manifest = response.ok
        ? await response.json().catch(() => null)
        : null;
      if (
        isReleaseManifest(manifest) &&
        manifest.commit === expectedCommit &&
        manifest.environment === environment
      ) {
        const session = await fetch(`${origin}/api/session`, {
          signal: AbortSignal.timeout(15_000),
        });
        if (
          session.status !== 401 ||
          ((await session.json()) as { error?: string }).error !==
            "Sign in to Softbox."
        )
          throw new Error("Frontend authentication check failed.");
        const login = await fetch(`${origin}/auth/login`, {
          redirect: "manual",
          signal: AbortSignal.timeout(15_000),
        });
        const location = login.headers.get("location");
        if (login.status !== 302 || !location)
          throw new Error("WorkOS login redirect failed.");
        const url = new URL(location);
        if (
          url.searchParams.get("client_id") !== target.workosClientId ||
          url.searchParams.get("redirect_uri") !== `${origin}/auth/callback`
        )
          throw new Error("WorkOS environment does not match the release.");
        return;
      }
      await wait(2000);
    }
    throw new Error("Public frontend does not report the expected release.");
  }
  async function prepare() {
    const previous = await api(`/v4/aliases/${target.domain}`);
    if (
      previous.projectId !== target.vercelProjectId ||
      !previous.deployment?.id
    )
      throw new Error(
        "Public domain must have a rollback deployment in the configured project.",
      );
    const baselineResponse = await fetch(
      `https://${target.domain}/release.json`,
      { cache: "no-store", signal: AbortSignal.timeout(15_000) },
    );
    const baseline = await baselineResponse.json();
    if (
      !baselineResponse.ok ||
      !isReleaseManifest(baseline) ||
      baseline.environment !== environment
    )
      throw new Error("Invalid frontend rollback manifest.");
    let deployment: any;
    let attempted = false;
    return {
      get frontend() {
        return deployment ? `https://${deployment.url}` : null;
      },
      previousFrontend: `https://${previous.deployment.url}`,
      async promote() {
        attempted = true;
        deployment = await api("/v13/deployments", "POST", request);
        console.log(`Vercel build started: ${deployment.id}`);
        const deadline = Date.now() + 15 * 60_000;
        for (;;) {
          deployment = await api(`/v13/deployments/${deployment.id}`);
          assertGitDeployment(deployment, target, environment, commit);
          if (deployment.readyState === "READY") break;
          if (["ERROR", "CANCELED"].includes(deployment.readyState))
            throw new Error(
              `Vercel build ${deployment.readyState}; inspect deployment ${deployment.id}.`,
            );
          if (Date.now() >= deadline)
            throw new Error("Vercel build timed out.");
          await wait(5000);
        }
        // Explicitly assign the environment's domain even when Preview auto-aliasing is disabled.
        await api(`/v2/deployments/${deployment.id}/aliases`, "POST", {
          alias: target.domain,
        });
      },
      async restore() {
        if (!attempted) return;
        if (!deployment?.id)
          throw new Error(
            "Vercel creation outcome unknown; operator recovery is required.",
          );
        let state = await api(`/v13/deployments/${deployment.id}`);
        if (!["READY", "ERROR", "CANCELED"].includes(state.readyState)) {
          await api(`/v12/deployments/${deployment.id}/cancel`, "PATCH");
          for (let i = 0; i < 30; i++) {
            state = await api(`/v13/deployments/${deployment.id}`);
            if (["READY", "ERROR", "CANCELED"].includes(state.readyState))
              break;
            await wait(1000);
          }
          if (!["READY", "ERROR", "CANCELED"].includes(state.readyState))
            throw new Error(
              "Cannot confirm Vercel cancellation; retain maintenance.",
            );
        }
        await api(`/v2/deployments/${previous.deployment.id}/aliases`, "POST", {
          alias: target.domain,
        });
        await health(`https://${target.domain}`, baseline.commit);
      },
      verify: () => health(`https://${target.domain}`),
    };
  }
  return { prepare };
}
