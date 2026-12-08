# Portable runner

Phase 7 adds signed release publication and a separate machine-local update
controller. See [update installation, choices and recovery](../../docs/runner-updates.md).

The same OCI package runs on a VPS and a Docker-enabled Daytona sandbox.
Supported baseline: Linux x86-64, Docker 28+ with cgroup v2 and default seccomp,
2 CPUs and 4 GiB RAM. Recommend 25 GiB disk; acceptance uses smaller dedicated
machines because of the Daytona account quota. The machine owner and Docker
administrator are trusted. This does not defend against a compromised kernel.

## Build and install

From the repository root:

```sh
pnpm runner:package .softbox/phase4/package
# Copy only the generated context to the target Docker host.
docker build --target runner -t softbox-runner:phase4 .softbox/phase4/package
docker build --target toolchain -t softbox-toolchain:phase4 .softbox/phase4/package
docker image inspect softbox-runner:phase4 --format '{{.Id}}'
docker image inspect softbox-toolchain:phase4 --format '{{.Id}}'
```

Run `python3 hosted/runner/install.py --provider vps --runner-image <sha256:...>
--toolchain-image <sha256:...>` as root on the target host. For Daytona use
`--provider daytona`. Images must already be available and identified by their
immutable digest or local image ID. Tags are rejected. Release metadata includes
checksums and exact Node/pnpm/dependency versions. The separate runner publication
workflow signs immutable OCI identities. The coordinator image contains the Docker
CLI; app toolchains do not.
The package allowlist and Docker context allowlist exclude repository secrets,
apps, deployment tools, shell assets, and development dependencies.

Docker must start on boot. On VPS, use the Docker system service. On Daytona,
use a Docker-enabled snapshot whose entrypoint starts the daemon with fresh
execution state per boot (Daytona retains `/run`); the default
Daytona image is unsuitable. See `Dockerfile.daytona`. Python 3 is needed only
for installation/acceptance. The installer doesn't install Docker, alter a VPS
firewall, or expose a public port. Run Caddy separately for the public HTTPS
transport selected in Phase 0. The Phase 4 API forwards encrypted, authenticated requests through this HTTPS endpoint.

The installer starts a restartable `softbox-runner-<root hash>` container and
publishes authenticated health on **127.0.0.1:4173**. `/health` requires the token
in `credentials/gateway-token`; tokens must not be put in command arguments or
URLs. Reinstallation replaces only that coordinator. The existing configuration
and token are retained; differing provider/root/toolchain configurations fail
instead of silently changing an installation. When an update public key is supplied,
installation pins it and starts the separate controller. Controller-managed
installations refuse direct replacement; use the three Settings choices instead.

## Storage and ownership

| Path under `/var/lib/softbox` | Purpose |
| --- | --- |
| `releases/` | Installed image identities |
| `config/` | Owner-controlled runner configuration and service grants |
| `credentials/` | Private machine, harness and feature credentials |
| `metadata/` | Disposable build output and proxy configuration |
| `workspaces/<app>/` | App source and installed dependencies, UID 1000 |
| `artifacts/<app>/` | Immutable published frontend/backend bytes |
| `volumes/<app>/<service>/` | Persistent app service data, UID 1000 |

Parents are coordinator-owned. App IDs are path-safe and mount paths must be
real directories with no symlink ancestors. Jobs never receive these parents,
other apps, credentials, the host PID namespace, host mounts or Docker socket.
The coordinator has Docker authority and must never import app code. The
existing dependency/bundler entrypoints dispatch through containers when
`SOFTBOX_RUNNER_CONFIG` is set. Default-state evaluation and backend compilation
run there too. Legacy in-process harness/backend startup fails closed in that
mode. The local development path remains available outside portable mode.

## Explicit operations

Use `docker exec <runner-container> node /opt/softbox/runner.mjs ...` as the
machine owner. These commands are **not exposed through HTTP**:

- `create-workspace <app>` creates a fresh empty workspace, refusing an existing
  directory. Copy onboarding source separately; installation never creates apps.
- `install-dependencies <app>` checks/install dependencies inside the boundary.
- `build <app> <version>` uses the existing Softbox bundler and publishes immutable
  candidate bytes. It never changes an active version or starts migrations.
- `run <app> <command> ...` runs an offline app operation.
- `run-registry <app> <command> ...` enables only the configured registry proxy.
- `service <app> <service>` starts an explicitly granted persistent service.

Every operation uses a read-only root, UID 1000, dropped capabilities,
no-new-privileges, default seccomp, a private PID/network namespace, 1 CPU,
1 GiB RAM (2 GiB for the native OpenCode terminal and its subprocesses),
128 PIDs, and a 256 MiB scratch filesystem. OpenCode limits pnpm to one extraction
worker and allows executable mappings in its temporary mount for OpenTUI. Ordinary builds have no
network. Dependency installs get an isolated internal bridge and a per-operation
authenticated CONNECT proxy. Only exact configured registry hosts on 443 are
allowed. DNS results are filtered for public IPv4 and dialed without a second
lookup; IPv6 targets and private/reserved destinations are refused. Direct
internet, host controls, sibling networks and metadata routes are unavailable.
Jobs have no external DNS resolver. Proxy credentials grant only that short-lived
registry route; no AI or machine credential is passed. Package managers requiring
other domains must receive an explicit owner registry allowlist change.
The root filesystem and scratch are bounded; app storage still requires host
free-space monitoring/quotas (operational limits are Phase 8).

A service grant is a root-owned file at `config/services/<app>.<service>.json`:

```json
{
  "image": "sha256:<64 hex digits>",
  "command": ["node", "/app/server.mjs"],
  "artifact": "v1"
}
```

This mounts only that app's immutable artifact directory at `/app` and that
service's persistent volume at `/data`. Without `artifact`, only `/data` is
mounted. Images must support UID 1000 and a read-only root. The owner can select
an appropriate database image; SQLite is optional. App-defined Compose files,
host paths, arbitrary capabilities, environment inheritance and published ports
are not accepted. Owner-granted services belonging to the same app share its internal network,
so an app can use a separately provisioned database. Other apps and jobs are
not attached. Cross-app grants, feature credentials and authenticated hosted
routing are later-phase work.
Repeated provisioning leaves an existing service running. Runner replacement or
restart does not restart it. A machine/Docker restart interrupts services until
Docker restarts their existing containers; their data and artifacts persist.

## Pairing and phase boundaries

Unpaired installations expose authenticated local health with `paired: false`.
To connect a paired runner, put the Phase 1 credential JSON in
`credentials/machine.json` and add matching `convexUrl` and `workspaceId` to the
owner-controlled runner config. Heartbeats verify both identities and report
actual capabilities. Invalid/revoked credentials produce unavailable health.
Phase 3 supplies machine-local Codex credentials. Phase 4 enables durable claims,
app creation, artifacts, previews, backend calls and promotion through the paired
runner. Existing edit/build/preview/promotion semantics are retained;
there is no automatic app build, migration, or promotion on installation.

Hosted releases now deploy Convex and the shell without invoking the old hosted
launcher or replacing this package on a registered machine. Runner publication
and owner-controlled activation are separate operations.

## Acceptance

Copy `acceptance.py` beside the packaged `install.py` on a dedicated test host.
Build the two tags above and run `python3 acceptance.py --provider vps|daytona`
as root. This refuses an existing `/var/lib/softbox-phase2`, creates synthetic
fixtures, performs real registry installation/candidate building, exercises the
actual launcher, and measures every app file across reinstallation/restart.
After a real host/provider restart, use `--verify-restart`; that mode never
recreates or rebuilds the fixture.

To build the Daytona snapshot with the boot wrapper, use
`hosted/runner/` as the Docker build context for `Dockerfile.daytona` (or the SDK's
`Image.fromDockerfile("hosted/runner/Dockerfile.daytona")`) and select `dockerd` as
the snapshot entrypoint. This entrypoint is for a dedicated sandbox: it starts
only the local Unix Docker socket, preserves Docker data, and avoids stale
containerd PID reuse after a sandbox restart. The wrapper does not touch app
storage or start app initialization commands.

## Phase 3: machine-local Codex

The current package pins Codex 0.164.0 and keeps a private credential store under
`credentials/harnesses/codex/`. The installer prints the public encryption key
and its SHA-256 JWK fingerprint. Verify that fingerprint when pairing and again
in Settings before sending an encrypted setup request. The machine private key
never enters Convex. Reinstallation retains it and existing authentication.

After pairing, use Settings → Harnesses → Codex → Sign in with ChatGPT, or expand
Use an API key. Device-code authorization happens at OpenAI. Requests and replies use
JWE; neither AI keys nor device codes are plaintext in Convex. The browser's reply
key lives only in memory. If the browser refreshes, start a new setup request.
Codex becomes active when the machine reports its connection; no separate model
selection or Save step is needed. Choose models and permissions in the native
terminal. Connection details contains the paired machine fingerprint and a
connection check. The browser checks the encryption key against the original
pairing automatically. Account and usage failures remain explicit.

Codex and the other bundled coding tools update through signed runner releases.
Use Check for updates from Codex connection settings to open Settings → Updates,
then select Update and restart, Install on next restart, or Later. A hosted
frontend deployment alone does not update an installed CLI.

Operator commands inside the installed coordinator container:

```sh
node /opt/softbox/runner.mjs credential-key
node /opt/softbox/runner.mjs codex-login chatgpt
node /opt/softbox/runner.mjs codex-status
node /opt/softbox/runner.mjs codex-disconnect
# Explicit app/model/revision; prompt arrives on stdin, never in argv.
node /opt/softbox/runner.mjs codex-run app_id MODEL REVISION
```

Never place API keys in command arguments. API-key setup uses the encrypted
browser channel. ChatGPT login is available through either that channel or the
owner's terminal. Native refreshable authentication is separate from app source;
only the selected app's harness receives it. Pipeline dependency installs,
builds and persistent services receive none of it. Authentication/model changes
start a separate session. Disconnect fences active and future local work; it does
not revoke provider authorization or erase historical backups.

This phase adds harness execution and credential enrollment, not hosted job
claims or app routing. Those capabilities remain false until Phase 4. After a
hard crash, stop orphan `softbox-codex-*` operations before removing a stale
`credentials/harnesses/codex/{setup,execution}.lock` directory; never clear an
active lock. 

## Phase 4 transport and recovery

Point Caddy at `127.0.0.1:4173` with a valid public HTTPS certificate. Register
only the HTTPS origin, without a path or custom port. DNS must resolve only to
public IPv4 addresses. The hosted adapter rejects redirects and private or IPv6
answers and pins the checked address while retaining TLS hostname verification.
Do not put the gateway health token in the public proxy configuration.

Hosted requests use `POST /__softbox/request` with an encrypted request capsule.
The paired machine key decrypts the route and payload; a one-use Convex grant
checks method, body hash, ownership and machine binding before execution. A
per-request proof authenticates returned bytes. No WorkOS cookie, machine bearer
or AI credential is forwarded into app code. Credential enrollment continues to
use the encrypted Convex channel.

The portable coordinator polls Convex directly and runs one operation at a time.
Interrupted edits retain their source and previous active version. After the
runner reconnects, use the interrupted run's Repair action to explicitly continue;
it does not automatically replay work. Queued dependent edits are cancelled.
Already-running work on an unreachable machine cannot be remotely killed.

The runner reconciles only containers labeled as transient execution for its
storage root. Owner-provisioned persistent services are unaffected. SQLite API
processes restart on demand after coordinator replacement, so requests can be
briefly unavailable. Existing app bundles and database files are not rebuilt or
migrated on startup. Promotion journals retain the existing recovery behavior.



## Phase 5 pairing and connections

For a new Daytona workspace, use **Settings → Machines**: save a Daytona API key
with sandbox/snapshot permissions, then click **Set up my machine**. Softbox creates
a private sandbox in that account, installs the current runner, pairs it to the
signed-in owner, verifies its encryption identity, and waits for live readiness.
No terminal commands or fingerprint copying are needed for this path. Daytona
bills infrastructure usage to that account. The sandbox retains its data and has
a 15-minute auto-stop interval; automatic deletion is disabled.

Setup runs in the background and survives browser refreshes. **Retry machine
setup** continues with the same sandbox after a connection, permission, quota or
installation failure. Setup never replaces an active machine or migrates existing
apps. VPS setup and the advanced existing-Daytona pairing option remain manual.

Native Vercel builds publish the allowlisted runner context under `/runner/`,
identified by its SHA-256. The provisioning worker verifies and retains that exact
package in Convex storage for the duration of setup; later frontend deployments
do not change an in-progress installation. Machine keys and bearer credentials
are generated on the sandbox, never returned to the browser or provisioning logs.

For manual installation:

Build the Phase 5 package with `pnpm runner:package .softbox/phase5/package`,
then build both Docker targets from that context and install by immutable image
ID as described above. Use a fresh dedicated installation for acceptance. The
installer refuses to switch the toolchain of an existing installation; signed
release activation/rollback uses the Phase 7 controller.

After installation, use the printed runner container name:

```sh
docker exec <runner-container> node /opt/softbox/runner.mjs pair-prepare
```

In the hosted desktop's **Settings → Machines**, choose Daytona or VPS, enter
the sandbox ID or HTTPS origin, and approve the printed pairing hash and verified
fingerprint. An authenticated new owner can provision their workspace here.
Within ten minutes, on that same machine:

```sh
docker exec <runner-container> node /opt/softbox/runner.mjs pair-finish https://<hosted-deployment>.convex.cloud
docker restart <runner-container>
```

Use the hosted deployment belonging to the intended staging or production
installation. Do not connect local development to either. These commands save
identity/configuration under the installation root and print no bearer secret.
A paired installation refuses silent identity replacement. The private pairing
code never needs to be copied to the browser. See Phase 0 networking requirements
for HTTPS/Caddy and the Docker-enabled Daytona snapshot.

**Harnesses** supports Codex ChatGPT/API-key login, Claude Code Anthropic API keys,
and a single OpenCode Zen API key. OpenCode needs no provider selection or separate
OpenAI/Anthropic keys. Its model choices intersect Zen's catalog with the pinned
OpenCode CLI's supported models. Zen's catalog is public: saving a key is not proof
of account access; credentials and credits are checked when an edit runs.
Verify the installer's fingerprint, connect,
and select a discovered model. Account access and usage limits can still reject
an edit. No implicit fallback is made. Connections and sessions are isolated by
harness, app, model and credential revision. Native package versions are in
`release.json`. Builds never receive these keys.

**Feature connections** stores distinct Images/OpenAI, Voice/TypeSafe and GitHub
keys on the machine. Images are used when an explicit app creation requests an
icon, voice uses the existing navigation control, and GitHub exposes an account
access check. Keys are saved through the encrypted setup channel; actual usage
checks provider access. Feature keys are not mounted into coding jobs.

**Restart runner** only restarts the coordinator and refuses active work.
Daytona server power needs its separate infrastructure connection. VPS server
power requires its hosting provider or manual action. All existing app machine
bindings, source, dependencies, artifacts and persistent service data remain in
place when pairing/restarting. Selecting another machine does not migrate apps.

Phase 5's live six-combination acceptance is still outstanding; see
[machine operations guide](../../docs/machine-operations.md).

## Prepared starter apps

A phase 6 package includes Tasks and Mini CRM source and initial builds under
`starters/<key>/<revision>/`. First boot requests authenticated installation only
for unfinished workspace reservations. No AI call or dependency installation is
needed to open them. Existing apps are skipped, and deletion tombstones prevent
reinstallation. Installation checkpoints the selected revision in private runner
metadata; partial retries preserve source, artifacts and SQLite records.

Changing a template affects new copies only. Keep a previously reserved template
revision available until outstanding installations have checkpointed it. A machine
change never migrates an unfinished starter implicitly. See the
[SQLite recovery guide](../../docs/sqlite-recovery.md) for backup and
real-provider acceptance.
