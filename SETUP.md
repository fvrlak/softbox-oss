# Softbox setup

Softbox runs its hosted desktop on Vercel, signs users in with WorkOS, and stores
coordination metadata in Convex. A portable runner on Daytona or your own VPS runs
apps, builds and the selected Codex, Claude Code or OpenCode harness. App source,
data and AI/feature credentials stay on that machine. App changes become preview
candidates before promotion. See [machine operations](docs/machine-operations.md)
for pairing, machine capabilities, limits and budgets.

Give this file to a coding agent for installation or repair. Follow the local
steps below in order. Hosted configuration has separate staging and production
instructions; never infer an environment from a cached sandbox ID.

## Local development

Use Node 24 (CI pins 24.14.0) and pnpm 10.17.1.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

These checks do not require Docker, Redis, MinIO or provider credentials.
Tests mock paid provider calls.

Start Docker Desktop (enable integration with your WSL distribution if needed).
Copy `dev/env.example` to `.env.development.local` and set the deployment name
and both URLs to a separate **development** Convex database that you own.
Use Convex to create that deployment before starting the local stack.
Authenticate the Convex CLI with your account if needed. Then run:

```bash
pnpm dev
```

For a newly created development database, set an empty `WORKOS_CLIENT_ID` once
with `pnpm exec convex env set WORKOS_CLIENT_ID '' --env-file .env.development.local`.
This keeps the auth config in development mode.

Open `http://127.0.0.1:4173`. The command starts Redis and MinIO in local Docker
containers, syncs and watches Convex functions in the development database, and
runs the shell, API and worker from this checkout. Shell edits hot-reload; worker
and API edits restart their process after current work finishes. No Git push or
staging deployment is needed. The first start downloads container images.

`pnpm dev:seed` builds and seeds the local wrapped apps without forcing a reset.
Create App and prompt editing use the normal build/preview/health/promotion flow.
AI work uses your existing local Codex login, or `OPENAI_API_KEY` explicitly set
in `.env.development.local`. Opening the desktop and seeding do not run AI tasks.

Ctrl+C stops the stack after active jobs finish. `pnpm dev:stop` requests shutdown
from another terminal (Linux/WSL), or stops leftover containers. Docker volumes
retain local queue/artifact data; Convex retains development app state. Local
storage credentials and the launcher PID live under ignored `.softbox/dev/`.
Local ports: shell 4173, API 4174, Redis 16379, MinIO 19000/19001; all bind to
loopback. The local desktop does not require WorkOS login.

`pnpm start` and `pnpm dev:shell` still run only Vite. `pnpm run doctor` checks
configuration without starting services. The full launcher reads only
`.env.development.local` and refuses registered staging/production databases.
It reads the explicit development configuration and refuses hosted targets.

To check a local desktop build with that development configuration:

```bash
pnpm build:shell --mode development
```

Use staging for WorkOS, BYOK connections and Daytona wake/stop verification.
Local development covers app creation, agent tasks and artifact forwarding.
App-local builds and wrapper tools
remain available; read the app's `AGENTS.md` and
[wrapper skill](skills/softbox-wrap-app/SKILL.md) first.

## Hosted setup and deployment

The public checkout runs local development and CI. Hosted releases require your
own services and operator configuration.

1. Provision distinct staging and production services using the
   [deployment environment guide](docs/deployment-environments.md).
2. Configure the [hosted workflow templates](hosted/examples/github-actions)
   and scoped credentials using the [staging release guide](docs/staging-releases.md).
3. Review the [runner setup](hosted/runner/README.md) and
   [runner update guide](docs/runner-updates.md). Sign your own runner releases
   and use the matching public verification key.
4. See [development visibility and recovery](docs/development-recovery.md)
   for diagnostics and recovery.

The hosted runtime has explicit first-party domain bindings in its validators
and WorkOS callbacks. Set your own bindings and provider redirects in your
deployment checkout before enabling hosted release automation.
