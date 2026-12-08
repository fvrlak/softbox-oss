# Reset a designated test account

`pnpm account:reset` is an operator command for repeating hosted onboarding.
It is read-only unless `--execute --confirm-email <exact-email>` is supplied.
It never deploys code or automatically seeds a replacement workspace.

The source distribution uses `test-account@example.invalid` as a fixture. To
enable this operator tool for your deployment, explicitly allowlist one of your
disposable test accounts in `worker/src/shared/accountReset.ts` in your deployment
checkout and rebuild both the backend and operator CLI from that checkout.
The explicit allowlist is in `worker/src/shared/accountReset.ts`. Gmail aliases
are not normalized: `test.account@example.invalid` is a different WorkOS lookup.
Adding another test account requires a reviewed code change and backend release.
There is no public reset endpoint or regular-user reset control.

## Prerequisites

Release the reset backend through the normal staging/production workflow before
using this command. Do not point local development at a hosted database or deploy
Convex directly to install this command.

From the repository root, provide the selected `.env.staging` or
`.env.production` with `SOFTBOX_ENVIRONMENT`, `CONVEX_DEPLOY_KEY`,
`WORKOS_API_KEY`, and `WORKOS_CLIENT_ID`. Use the API key belonging to that
WorkOS environment. The client ID and deployment key must match the checked-in
environment registry. Explicit `SOFTBOX_STAGING_...` or
`SOFTBOX_PRODUCTION_...` process variables can override that file; ambient
`.env.local` and unprefixed credentials are not loaded.

The deployment's existing encrypted Daytona connection is used for machine
cleanup. Its key needs sandbox stop/delete and snapshot read/delete access.

## Preview and reset

Preview the production account:

```bash
pnpm account:reset -- --env production --email test-account@example.invalid
```

Review the environment, WorkOS user ID, apps, active jobs, record counts,
sandbox references, setup snapshots, and blockers. The preview does not change
WorkOS, Convex, machines, or files and never outputs decrypted connections.

Reset machine onboarding, retaining the WorkOS login:

```bash
pnpm account:reset -- --env production --email test-account@example.invalid --execute --confirm-email test-account@example.invalid
```

The next sign-in starts at machine setup. For a full signup test, include
`--delete-login` in both the preview and the execution:

```bash
pnpm account:reset -- --env production --email test-account@example.invalid --delete-login
pnpm account:reset -- --env production --email test-account@example.invalid --delete-login --execute --confirm-email test-account@example.invalid
```

After a full purge, use a new private browser window to sign up again. There is
no special simulated onboarding path; the account uses the real product flow.
Use `--env staging` for the same operation in staging.

## What execution removes

The command locks the target account and revokes its machine credentials, stops
and deletes its Daytona sandboxes, and verifies their absence before clearing
cloud records. Deleting a sandbox destroys its entire disk, including source,
app databases, artifacts, credentials, and any other files on that sandbox.
Revoked historical machines are included, not just the active machine.
Setup-specific Daytona snapshots and temporary Convex setup archives are removed.

Convex cleanup runs in batches and covers apps, files, jobs, versions, pipeline
history, activity chunks, runtime errors, boxes, shell selections, starter state,
machine requests and credentials, provisioning records, usage, connections,
machine registrations, and the workspace. Pending/running jobs lose machine
access and are terminated when their sandbox stops; their records are removed
after external cleanup.

Security audit history, global runner releases, provider backups, and external
AI-provider accounts retain their existing policies. This is an onboarding reset,
not a legal data-erasure process. Full purge also deletes the WorkOS user after
Softbox cleanup; a minimal reset tombstone continues to deny its old identity.

## Blockers and recovery

The command refuses to start while provisioning or another workspace operation
is running, if ownership is inconsistent, if a sandbox is referenced by another
account, or if a tenant table exceeds 1,000 records. VPS installations and legacy
external artifacts require a separate cleanup implementation; they are reported
as blockers and are not silently left behind by a successful reset.

If a provider call fails, records and the reset lock remain intact. Rerun the
same command, with the original `--delete-login` choice, to resume. Do not
manually clear the lock and re-onboard over a partially deleted account.
An interrupted full purge can resume even if WorkOS deletion already succeeded.

If the stored Daytona key has become invalid, execution accepts
`--daytona-key-stdin`. Pipe a replacement key from your secret manager into the
command's stdin; never put it in command arguments. The selected environment's
`SOFTBOX_CONNECTION_ENCRYPTION_KEY` is also required locally for this override.
The key is encrypted before it crosses the Convex boundary, is not printed or
saved, and must be supplied again on retries. Interactive entry is rejected to
avoid terminal echo. The override must belong to the organization owning the
previewed resources. A missing connection must be repaired before starting a
reset.
