# Automated releases

Push committed changes to `staging` (or run `pnpm run deploy -- staging`).
The GitHub Actions release workflow
runs typechecking/tests, updates the backend when needed, then asks Vercel to
build the exact Git commit. No Codex generation job is part of deployment.

| Branch | GitHub Environment | Vercel environment | Domain |
| --- | --- | --- | --- |
| `staging` | staging | Preview, variables scoped to `staging` | `staging.softbox.ai` |
| `main` | production | Production | `app.softbox.ai` |

Both use the same Vercel project. Install the [workflow templates](../hosted/examples/github-actions)
into `.github/workflows/` in your deployment checkout and set the repository
variable `SOFTBOX_RELEASE_REPOSITORY` to its exact `owner/repo`.
Independent Vercel push deployments are disabled in `vercel.json` so frontend
changes cannot race ahead of their backend. Other branches do not deploy.

## Credentials

Configure these secrets separately in GitHub Settings → Environments → staging
and production. Values must match the selected existing environment:

- `CONVEX_DEPLOY_KEY`: deployment-scoped key for its Convex deployment.
- `VERCEL_TOKEN`: access to the shared Vercel project.
- `VERCEL_AUTOMATION_BYPASS_SECRET`: if deployment protection requires it.

Set the environment variable `VERCEL_ORG_ID` to the Vercel team ID.
`GITHUB_TOKEN` is supplied automatically with read access to repository contents
and Actions runs. Never commit credentials. Fill in `hosted/daytona/release-environments.json` with your own target registry
in the deployment checkout. The public file contains placeholders.

Vercel retains separate frontend/API variables: Convex URL, WorkOS client/key,
cookie secret, connection encryption key and connection token. Global runtime
tokens are retired; runners authenticate with revocable machine credentials.
Preview variables must be scoped specifically to `staging`. Keep backend deploy
keys out of Vercel and provider credentials out of `VITE_` variables.

## Release order

Actions installs with the frozen lockfile on Node 24 and runs checks once.
Changes requiring a backend release deploy compatible Convex functions before
the shell. Hosted releases do not acquire machine maintenance, drain jobs,
connect to Daytona/VPS, or install/restart any user runner. The workflow no longer
receives machine or Daytona credentials.

After the backend deployment passes, Vercel builds the exact SHA using the correct
branch variables. Its build validates environment identity and builds the
shell/API; the workflow's already-passed checks are not repeated. The workflow
verifies the public release SHA, unauthenticated session rejection and WorkOS
login redirect. Frontend-only and documentation
changes publish a new frontend SHA without waking the backend. A successful
same-commit retry verifies the existing release without rebuilding.

Releases are serialized across both environments and are never automatically
cancelled in progress. Retry a failure using **Re-run jobs** in Actions, rather
than bypassing the coordinator with Vercel Redeploy. Check the affected user
flow on staging before [promoting the exact commit](production-releases.md).

## Recovery

On frontend failure the coordinator attempts to restore the previous Vercel
domain. Registered runners are unaffected. Inspect Actions logs and the public
release manifest before retrying a cancelled or failed hosted workflow.

Convex schema/functions are not automatically rolled back. Backend migrations
must remain compatible with the previous frontend/runtime; destructive data
migrations need a separate operator plan. Automated releases do not seed/reset
apps or change app preview-before-promotion behavior. Existing runtime data and
sandbox lifecycle settings remain in place.

## Independent runner releases

Use the separately dispatched **Publish runner** workflow to advertise signed,
immutable runner/toolchain images. Machine owners select **Update and restart**,
**Install on next restart**, or **Later** in Settings. Hosted deployments never
select an update for them. Controlled staging-machine acceptance uses those same
owner controls on dedicated fixtures. See [runner updates](runner-updates.md)
for trust/signing configuration, compatibility, rollback and recovery, .
