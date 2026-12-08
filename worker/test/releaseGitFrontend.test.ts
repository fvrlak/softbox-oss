import { afterEach, expect, it, vi } from "vitest";
import {
  gitDeploymentRequest,
  assertGitDeployment,
  gitFrontend,
} from "../../hosted/daytona/releaseGitFrontend";
const commit = "c".repeat(40);
const previousCommit = "b".repeat(40);
const target = {
  sandboxId: "sandbox",
  convexUrl: "https://test.convex.cloud",
  domain: "staging.softbox.ai",
  vercelProjectId: "project",
  workosClientId: "client",
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("pins the exact Git commit while retaining staging branch variables", () => {
  expect(gitDeploymentRequest(target, "staging", commit, "123")).toMatchObject({
    project: "project",
    gitSource: { type: "github", repoId: "123", ref: "staging", sha: commit },
  });
  expect(
    gitDeploymentRequest(target, "production", commit, "123"),
  ).toMatchObject({
    target: "production",
    gitSource: { ref: "main", sha: commit },
  });
});

it("rejects builds of a different project, SHA, branch or environment", () => {
  const d = {
    projectId: "project",
    gitSource: { sha: commit },
    meta: { githubCommitRef: "staging" },
    target: null,
  };
  expect(() => assertGitDeployment(d, target, "staging", commit)).not.toThrow();
  for (const mismatch of [
    { projectId: "other" },
    { gitSource: { sha: previousCommit } },
    { meta: { githubCommitRef: "main" } },
    { target: "production" },
  ])
    expect(() =>
      assertGitDeployment({ ...d, ...mismatch }, target, "staging", commit),
    ).toThrow();
});

function fixture(state = "READY") {
  vi.stubEnv("VERCEL_TOKEN", "private-token");
  vi.stubEnv("VERCEL_ORG_ID", "team");
  vi.stubEnv("GITHUB_REPOSITORY_ID", "123");
  let live = previousCommit;
  let status = state;
  const calls: { path: string; method: string; body: any }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL | string, init?: RequestInit) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ path: url.pathname, method, body });
      let response: any;
      if (url.hostname !== "api.vercel.com") {
        expect(new Headers(init?.headers).has("Authorization")).toBe(false);
        if (url.pathname === "/release.json")
          response = { releaseFormat: 3, commit: live, environment: "staging" };
        else if (url.pathname === "/api/session")
          return new Response(
            JSON.stringify({ error: "Sign in to Softbox." }),
            { status: 401 },
          );
        else if (url.pathname === "/auth/login")
          return new Response(null, {
            status: 302,
            headers: {
              location:
                "https://api.workos.com/user_management/authorize?client_id=client&redirect_uri=https%3A%2F%2Fstaging.softbox.ai%2Fauth%2Fcallback",
            },
          });
      } else if (url.pathname.startsWith("/v4/aliases/"))
        response = {
          projectId: "project",
          deployment: { id: "previous", url: "previous.vercel.app" },
        };
      else if (url.pathname === "/v13/deployments")
        response = { id: "candidate", url: "candidate.vercel.app" };
      else if (url.pathname.endsWith("/cancel")) {
        status = "CANCELED";
        response = {};
      } else if (url.pathname.endsWith("/aliases")) {
        live = url.pathname.includes("previous") ? previousCommit : commit;
        response = {};
      } else
        response = {
          id: "candidate",
          url: "candidate.vercel.app",
          projectId: "project",
          gitSource: { sha: commit },
          meta: { githubCommitRef: "staging" },
          target: null,
          readyState: status,
        };
      return new Response(JSON.stringify(response), { status: 200 });
    }),
  );
  return {
    calls,
    setStatus: (value: string) => {
      status = value;
    },
  };
}

it("waits for the coordinator to request promotion, then builds and verifies the public release", async () => {
  const { calls } = fixture();
  const release = await gitFrontend(target, "staging", commit).prepare();
  expect(calls.some((call) => call.method === "POST")).toBe(false);
  await release.promote();
  await release.verify();
  expect(
    calls.find((call) => call.path === "/v13/deployments")?.body.gitSource.sha,
  ).toBe(commit);
  await release.restore();
  expect(
    calls.some((call) => call.path === "/v2/deployments/previous/aliases"),
  ).toBe(true);
});

it("cancels a still-running build before restoring the previous domain", async () => {
  const { calls, setStatus } = fixture("ERROR");
  const release = await gitFrontend(target, "staging", commit).prepare();
  await expect(release.promote()).rejects.toThrow("ERROR");
  setStatus("BUILDING");
  await release.restore();
  const cancel = calls.findIndex((call) => call.path.endsWith("/cancel"));
  const restore = calls.findIndex(
    (call) => call.path === "/v2/deployments/previous/aliases",
  );
  expect(cancel).toBeGreaterThan(-1);
  expect(restore).toBeGreaterThan(cancel);
});
