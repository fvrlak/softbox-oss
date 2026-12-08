# Automatic VPS setup

In hosted Settings, select **Your VPS**, enter a public IPv4 address, SSH
username and private key or password, then click **Connect VPS**. SSH port and
encrypted-key passphrase are optional advanced fields. Setup installs Docker
when absent, builds the published portable runner, configures HTTPS, pairs the
machine, and verifies its public encrypted health response. No domain, terminal
commands, pairing hashes or fingerprints are required for automatic setup.
Afterward, connect an AI tool and save a model selection as on Daytona.

## Supported servers

- Ubuntu/Debian Linux on x86-64 with cgroup v2 and a public IPv4 address.
- Root access, or sudo using the login password. SSH key users need passwordless
  sudo. Existing Docker installations must be version 28 or later.
- At least 25 GiB total disk space is recommended; installation checks for
  2 GiB free. Image builds also need enough memory and access to Docker Hub/npm.
- SSH must be reachable from the hosted installer. TCP ports 80 and 443 must
  be available and reachable from the internet. Setup refuses occupied ports
  and does not overwrite an existing web server or hosting firewall policy.

Automatic HTTPS uses the IP-derived `sslip.io` hostname and the pinned Caddy
image in `worker/src/machines/vpsInstall.ts`. Certificates and renewal state
remain on the VPS. This is a dependency on public DNS and ACME availability;
the user does not register a domain. Servers behind restrictive cloud firewall
rules still need the account owner to permit the required ports. An IP and SSH
credentials cannot authorize changing an unrelated hosting-provider account.

## Credentials and recovery

The authenticated HTTP endpoint validates the target and encrypts credentials
with the environment/owner-bound connection key before sending them to Convex.
Public queries expose only progress and server details. Worker exceptions and
SSH stderr are never logged or returned. Credentials are removed from the
setup record on success, failure, cancellation, lease timeout or the 45-minute
absolute timeout. Retrying requires entering credentials again.

SSH uses first-use host trust, pins that host key for subsequent attempts and
rejects changes before authenticating. Only literal public IPv4 targets are
allowed. Shell parameters are validated/quoted; passwords travel over SSH stdin,
never command arguments. The runner generates its own machine keys. Automatic
fingerprint verification becomes available only after public HTTPS and machine
identity checks pass.

Each installation gets dedicated `/opt/softbox-install-<id>` and
`/var/lib/softbox-<id>` directories. Retries resume the same installation, with
leases preventing concurrent workers and generations rejecting stale callbacks.
Stop setup forgets the credentials and invalidates pending invitations; a
background installation already started may finish on the server. Reconnect to
resume it. Setup never migrates apps or provider credentials from another
machine. A disconnected completed installation is not silently adopted again.

Server power remains controlled by its hosting provider. Once connected,
Softbox communicates with the runner without SSH credentials and can restart
the runner. Manual pairing remains available under a collapsed advanced option.

## Verification

Automated tests cover owner isolation, encrypted intake requirements, concurrent
setup exclusion, lease/generation fencing, credential removal, failed readiness,
automatic fingerprint verification, public-address restrictions, script syntax,
SSH host-key changes, sudo password/stdin separation, and the browser form.
