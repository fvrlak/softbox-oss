# Daytona machines

The hosted desktop/API runs on Vercel with WorkOS and Convex. Daytona runs the
same portable signed runner as the VPS provider; it does not host a second copy
of the desktop or a legacy Redis/MinIO/login stack.

Set up Daytona through the signed-in Settings flow. Its infrastructure API key
is validated and separately encrypted in hosted coordination so Softbox can wake
a stopped sandbox. Coding harness and feature credentials are enrolled through
the verified machine's encrypted setup channel and stored only on that machine.

The supported installation uses the Docker-enabled provider snapshot and pinned
runner/toolchain images, separated from persistent app workspaces, artifacts,
credentials and database/service volumes. Existing installation services start
with the machine. Use Settings for coordinated start/stop/restart and for owner
runner-update choices. Updates drain work and probe health while preserving apps;
a hosted shell release never forces an update.

Operator recovery controls require an explicit environment:

```bash
pnpm env:status -- staging
pnpm daytona:start -- staging
pnpm stop -- staging
```

These commands use the selected registry sandbox and control power only. They
never launch a second runtime, install dependencies or select another release.
Inspect active work before an operator stop and retain positive auto-stop.
Use the provider console to inspect a bounded private runner/updater log snapshot.

See [machine operations](machine-operations.md) for pairing and recovery, and
[signed updates](runner-updates.md) for runner releases.
