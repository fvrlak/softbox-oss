# Deployment environments

The hosted desktop/API uses one Vercel project, separate staging/production
WorkOS applications and separate Convex databases. Local development uses its
own Convex database; never point `pnpm dev` at either hosted database.

`hosted/daytona/release-environments.json` contains placeholder targets. Fill it
in with your own separately provisioned targets in your deployment checkout.
The registry lists identities and should contain no secrets. User ownership and
selected machines live in Convex.

For local operator commands, keep `.softbox/environments.json` private and
configure scoped `.env.staging`/`.env.production` credentials as required. Use an
explicit environment; generic process credentials and old sandbox-state files
are never a fallback. `pnpm env:status -- staging` reads machine lifecycle;
operator start/stop controls power without installing or replacing a runner.

Hosted releases need only the selected Convex deployment key, Vercel token and
optional deployment-protection bypass. They deploy compatible backend functions,
then request a native Vercel Git build. See [staging releases](staging-releases.md)
and [production promotion](production-releases.md).
Vercel validates the selected branch/project, Convex URLs, WorkOS client and
hosted authentication configuration. The obsolete environment-wide runtime token,
developer OAuth identity and global workspace flags were removed in Phase 10.

Runners authenticate with revocable per-machine credentials after owner pairing.
AI/feature credentials stay on the machine. Hosted Daytona infrastructure keys
remain separately encrypted because a stopped machine cannot wake itself.
See [machine operations](machine-operations.md). Signed runner releases and user-chosen
activation are independent from the centrally deployed hosted shell.
