# Runner releases and updates

Hosted releases and machine releases are independent. `.github/workflows/release.yml`
deploys compatible Convex functions and the shell/API, retaining the exact-commit
staging gate for production. It has no machine credentials and does not connect
to Daytona or a VPS. Publishing a runner only makes it available in Settings.
Existing installations stay on their chosen release.

## Release publication

Dispatch `release.yml` on `staging` with `runner_version` while the dedicated
runner workflow exists only on that branch; GitHub registers manual dispatches
only for workflow files on the default branch. The dispatch calls
`.github/workflows/runner-release.yml` without running the hosted release job.
Once the runner workflow reaches `main`, it can also be dispatched directly on
either branch with `version`. Use a unique semantic version such as
`7.0.0-phase7.1`. Publication runs checks,
builds the allowlisted package, and publishes Linux/amd64 runner and toolchain
images in GHCR. Dependencies, Node, pnpm and native harnesses retain their pinned
versions. `release.json` contains package file checksums. The signed descriptor
contains both immutable OCI digests, version, commit, protocol, architecture,
controller/metadata formats, disk requirement and release notes.

Configure these before first publication:

- GitHub staging secret `SOFTBOX_RUNNER_RELEASE_PRIVATE_KEY`: an Ed25519 PKCS#8 PEM
  signing key. Keep its backup outside the repo, machines and hosted application.
- GitHub staging and production variable `SOFTBOX_RUNNER_RELEASE_PUBLIC_KEY`:
  the matching SPKI PEM public key. Production needs only the public key.
- Environment-scoped `CONVEX_DEPLOY_KEY`, as for hosted releases.
- Both GHCR packages (`<owner>/softbox-runner` and `<owner>/softbox-toolchain`)
  must be public. Publication checks anonymous digest access before advertising;
  no registry password is distributed to users. GitHub initially creates packages
  private; set their visibility once and rerun publication.
- Commit the matching public key at `hosted/runner/release-public-key.pem`.
  Native Vercel builds use this file for new onboarding packages. The packager
  refuses a mismatched `SOFTBOX_RUNNER_RELEASE_PUBLIC_KEY` environment value.
  The bundled verification key is for official releases. Use your own matching
  public key for independently signed releases. Keep the private key out of Vercel
  and the repository.

Deploy the new hosted schema before invoking runner publication. `runnerUpdates:publish`
is internal and deployment-key-only; it rejects replacing an existing version's
payload or signature. Retries reuse the already advertised descriptor without
rebuilding its images. Production promotes the identical staged descriptor and
requires the exact commit's successful hosted staging workflow and live staging
SHA. Retain GitHub release assets and all referenced GHCR digests for the support
window; no automated registry cleanup is configured.

For local packages without an explicit `SOFTBOX_RUNNER_VERSION`, the version has a
content-derived suffix. Different onboarding bytes cannot silently reuse a fixed
version label. These packages are for new installations; a hosted deployment
never installs their contents over an existing app or runner.

## Installation and trust

The installer reads the runner version from the immutable image. With a packaged
`release-public-key.pem` (or explicit `--release-public-key /path/to/key.pem`), it
creates `config/updater.json` and the separate restartable
`softbox-updater-<root hash>` container. It pins the public key and port; repeated
installation cannot silently rotate trust or replace a managed runner. Without
a public key, the runner works but reports update controls unavailable.

Existing Phase 6 machines need an explicit, idle, owner-operated bootstrap to a
Phase 7 coordinator/controller. There is no claim that the old runner can install
this controller itself. Preserve its existing toolchain identity for that initial
installer operation. Subsequent signed activations can switch the toolchain for
future explicit builds. Reinstalling an identical managed image leaves the runner
alone and can start/recreate its controller when the same public key is supplied.

The controller runs fixed code from its initial image and uses format 1. It is
not automatically self-replaced by a runner release. Compatible runner releases
must continue supporting this controller. A future controller/security upgrade
requires an explicit owner installation procedure; a format-2 descriptor fails
closed today. Trust-key rotation also requires an owner operation; a release
cannot replace its own signing authority.

## Choices and activation

Settings → Machines offers release notes and three choices:

- **Update and restart:** download and verify images, pause new work, drain current
  work, and activate. It does not reboot the machine.
- **Install on next restart:** stage the images and persist the current runner boot
  identity. Activation waits for a subsequent runner start, including machine
  restart. Restarting only the controller does not activate the update.
- **Later:** persist the choice without downloading or activating. A newer choice
  can cancel a pending drain; an activation already committed must finish/recover.

Choices are scoped to the authenticated workspace's active machine and a specific
immutable release. Convex revisions prevent stale choices and delayed heartbeats
from erasing a newer choice. Immediately before replacement, the controller asks
the local authenticated runner for a transactional activation grant. A revoked
machine, changed revision or Later choice is rejected. No general remote command
or user-supplied URL is accepted.

The controller's durable journal is `releases/update-journal.json` (format 1).
The coordinator checks its admission barrier before claims, enrollment and
hosted operations. Draining waits for active jobs, creation, starter installation,
credential setup and in-flight app requests. After ten minutes, it abandons the
update and resumes admission without killing active work. The owner can retry.
Local authenticated health remains available during activation.

Activation saves the previous immutable image and complete runner configuration
before stopping anything. It gracefully stops only the labeled coordinator,
atomically writes the selected runner config, starts the replacement and probes
its ready/protocol-compatible version. The app remains paused until health passes.
After two minutes without readiness, or any interrupted switch, the controller
restores the recorded previous image and configuration. A failed rollback keeps
the journal/barrier and retries recovery. Old images are never pruned.

Select an earlier published compatible release in Settings for an explicit
software rollback. Automatic failed-activation rollback also works for the initial
locally installed image, even if it has no catalog entry. This rolls back Softbox
software, not user edits or databases. No rollback may restore an app-data backup
or switch an app's active version.

## Privileges and preservation

The controller directly mounts only runner config, release metadata, the local
health capability and Docker socket. It does not mount app directories or harness/
machine credentials. Its fixed Docker operations inspect/pull immutable images,
inspect the one exact coordinator name/root label, stop it without forced killing,
and recreate it with the fixed coordinator mounts and limits. It never runs package
installation, app builds/migrations, application code, pruning, service replacement,
or release-supplied hooks.

The Docker socket still grants host-level authority. Limited mounts do not sandbox
a compromised controller: the machine owner, Docker daemon, coordinator/controller
code and release signer are trusted. App jobs have neither the socket nor access
to controller state. No claim is made that read-only mounts remove Docker authority.

App source, dependencies, configuration, immutable artifacts, active versions and
persistent service/database volumes are outside updater writes. SQLite processes
owned by the coordinator restart on demand, so requests pause briefly; separately
provisioned service containers keep running. Normal updates never seed/rebuild apps.
Changing toolchain versions affects future explicitly requested builds only.

## Compatibility and recovery

Hosted deployments support protocol 1 for all currently released portable runners,
including Phase 6. New fields/capabilities are optional; older runners never need
to report update fields to keep serving jobs. Phase 7 runner updates additionally
require controller format 1 and runner metadata format 1. Every published release
must preserve those formats and the existing credential/session/starter metadata;
this phase performs no internal migration. All published format-1 releases remain
supported until an explicit future support window/deprecation policy replaces this
baseline. A protocol/format change cannot be introduced as a routine hosted push.

After a host outage, start Docker and the controller. Its journal determines
recovery; do not delete the journal, prune prior images, or rewrite app volumes.
Check controller logs and `releases/update-journal.json` on the machine. If storage
is full, free unrelated space without deleting app data or retained rollback images.
If pairing was revoked or Convex is offline, restore that connection before readiness
can pass. An unresponsive old coordinator is never force-killed by the updater;
resolve its shutdown before retrying. Operator-held Docker/root access is the final
recovery path, with app data preservation required.

References: [Docker stop timeout semantics](https://docs.docker.com/reference/cli/docker/container/stop/)
and [GHCR visibility and digest pulls](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).
