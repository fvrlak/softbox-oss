# Development visibility and recovery

Local development runs `pnpm dev` with a dedicated development Convex database,
Docker Redis/MinIO and the shell/API/worker. Follow [SETUP.md](../SETUP.md).
The launcher streams diagnostics to the terminal and preserves local data on
shutdown. Use `pnpm dev:stop` to stop that development stack.

Hosted releases use GitHub Actions and native Vercel builds. Compare the desktop
staging badge, `/release.json` and the workflow's exact commit. Inspect the
selected GitHub Environment's workflow for deployment diagnostics; hosted
releases never start or replace user runners.

For application failures, inspect the selected app's job/progress details in the
signed-in desktop. Jobs, leases and progress are coordinated by Convex; hosted
runners do not use the local development BullMQ queue. An expired lease fences
stale completion without silently replaying a partially applied edit.

For runner diagnostics, connect to the selected machine through its provider
console or SSH. Identify its runner/updater containers through the `ai.softbox.runner-root` and
`ai.softbox.updater-root` Docker labels matching the installation root, then
capture a bounded snapshot with
`docker logs --tail 200 <container>`. Do not assume a fixed installation root or
container name. Diagnostic output may contain private application content;
keep it private and redact credentials before sharing. A stopped Daytona machine
must be started explicitly; inspecting it can extend its activity countdown.

Use Settings for coordinated machine lifecycle controls. `pnpm env:status --
staging`, `pnpm daytona:start -- staging` and `pnpm stop -- staging` are explicit
operator controls for the registered acceptance sandbox. Operator start/stop
controls machine power only; they never install source, run a second launcher,
select an update or promise application readiness. Check for active work before
an operator stop. VPS runner restart and VPS server power remain separate.

Use [runner update and recovery](runner-updates.md) for signed updates, activation,
drain and software rollback. See [machine operations](machine-operations.md)
for pairing, revocation and replacement. Restoring runner software
never restores application data; users must back up their chosen databases and
services separately. Normal updates preserve source, dependencies, bundles,
active app versions, configuration and app databases.
