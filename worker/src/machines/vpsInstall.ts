import { createHash } from "node:crypto";
import { shellQuote } from "./vpsSsh";
import { vpsEndpoint } from "./vpsInput";

const caddyImage =
  "caddy:2.11.4-alpine@sha256:6aeddd44c3078b0f9a35206472a11420648a79c184603ef95957d0a20044cb2b";
export function vpsPaths(installation: string) {
  if (!/^[a-f0-9]{32}$/.test(installation))
    throw new Error("Invalid installation ID");
  const root = `/var/lib/softbox-${installation}`;
  return {
    root,
    directory: `/opt/softbox-install-${installation}`,
    runner: `softbox-runner-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`,
    proxy: `softbox-https-${installation}`,
    port: 20000 + (parseInt(installation.slice(0, 4), 16) % 30000),
  };
}
export function vpsInstallScript(input: {
  installation: string;
  host: string;
  packageUrl: string;
  packageHash: string;
  generation: number;
}) {
  const p = vpsPaths(input.installation);
  const hostname = new URL(vpsEndpoint(input.host)).hostname;
  if (
    !/^https:\/\/[a-z0-9.-]+\/api\/storage\/[a-f0-9-]+$/.test(
      input.packageUrl,
    ) ||
    !/^[a-f0-9]{64}$/.test(input.packageHash) ||
    !Number.isSafeInteger(input.generation) ||
    input.generation < 1
  )
    throw new Error("Invalid release");
  return `#!/bin/sh
set -eu
umask 077
cd ${p.directory}
exec 9>install.lock
flock -n 9 || exit 0
test ! -f installed.json || exit 0
rm -f failed
printf '%s' '${input.generation}' > attempt
failure=install
trap 'printf "%s" "$failure" > ${p.directory}/failed' EXIT
failure=platform
test "$(uname -m)" = x86_64
. /etc/os-release
case "$ID" in ubuntu|debian) ;; *) exit 1 ;; esac
test -d /sys/fs/cgroup && test -f /sys/fs/cgroup/cgroup.controllers
failure=packages
export DEBIAN_FRONTEND=noninteractive
apt-get -o DPkg::Lock::Timeout=120 update
apt-get -o DPkg::Lock::Timeout=120 install -y ca-certificates curl python3 util-linux iproute2
failure=docker
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl --fail --silent --show-error --proto '=https' --max-time 60 https://download.docker.com/linux/$ID/gpg -o /etc/apt/keyrings/softbox-docker.asc
  chmod a+r /etc/apt/keyrings/softbox-docker.asc
  printf 'deb [arch=amd64 signed-by=/etc/apt/keyrings/softbox-docker.asc] https://download.docker.com/linux/%s %s stable\n' "$ID" "$VERSION_CODENAME" > /etc/apt/sources.list.d/softbox-docker.list
  apt-get -o DPkg::Lock::Timeout=120 update
  apt-get -o DPkg::Lock::Timeout=120 install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin
  systemctl enable --now docker
fi
docker info --format '{{json .}}' | python3 -c 'import sys,json; i=json.load(sys.stdin); assert int(i["ServerVersion"].split(".")[0]) >= 28 and i["CgroupVersion"] == "2"'
failure=ports
if ! docker inspect ${p.proxy} >/dev/null 2>&1; then
  python3 - <<'PY'
import socket
for port in [80, 443, ${p.port}]:
    with socket.socket() as s:
        s.bind(('0.0.0.0', port))
PY
fi
failure=disk
python3 - <<'PY'
import shutil
assert shutil.disk_usage('/var/lib').free >= 2 * 1024**3
PY
failure=download
curl --fail --silent --show-error --proto '=https' --max-time 120 ${shellQuote(input.packageUrl)} -o package.tgz
echo '${input.packageHash}  package.tgz' | sha256sum -c -
mkdir -p package
tar -xzf package.tgz -C package
cd package
failure=build
docker build --target runner -t softbox-runner:${input.installation} .
docker build --target toolchain -t softbox-toolchain:${input.installation} .
runner_image=$(docker image inspect softbox-runner:${input.installation} --format '{{.Id}}')
toolchain_image=$(docker image inspect softbox-toolchain:${input.installation} --format '{{.Id}}')
failure=runner
python3 install.py --provider vps --root ${p.root} --port ${p.port} --runner-image "$runner_image" --toolchain-image "$toolchain_image" > ../runner.json
cd ..
failure=https
mkdir -p https-data https-config
cat > Caddyfile <<'CADDY'
{
  admin off
}
${hostname} {
  reverse_proxy 127.0.0.1:${p.port}
}
CADDY
if ! docker inspect ${p.proxy} >/dev/null 2>&1; then
  docker run -d --name ${p.proxy} --label ai.softbox.installation=${input.installation} --restart unless-stopped --network host \
    --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges:true \
    --memory 128m --pids-limit 100 \
    --mount type=bind,source=${p.directory}/Caddyfile,target=/etc/caddy/Caddyfile,readonly \
    --mount type=bind,source=${p.directory}/https-data,target=/data \
    --mount type=bind,source=${p.directory}/https-config,target=/config \
    ${caddyImage}
else
  test "$(docker inspect ${p.proxy} --format '{{index .Config.Labels "ai.softbox.installation"}}')" = '${input.installation}'
  docker start ${p.proxy}
fi
mv runner.json installed.json
trap - EXIT
`;
}

export const vpsFailureMessage = (code: string) =>
  ({
    ssh: "Could not sign in to your server. Check the IP address, SSH port, username and credentials, and that SSH is reachable.",
    "host-key":
      "The server's SSH identity changed. Setup stopped to protect your credentials. Contact support before reconnecting.",
    admin:
      "The SSH account needs administrator access. Use root, or a sudo account (passwordless sudo when using a key).",
    platform:
      "Automatic setup needs an Ubuntu or Debian x86-64 server with cgroup v2.",
    packages:
      "Could not install system packages. Check the server's package manager and internet access.",
    docker:
      "Could not prepare Docker. Existing installations need Docker 28 or newer with cgroup v2.",
    ports:
      "This server already uses a port needed by Softbox. Use a fresh VPS with ports 80 and 443 available.",
    disk: "The server needs at least 2 GiB free for installation; use a VPS with at least 25 GiB total disk space.",
    build:
      "Could not build the runner. Check available disk space, memory and access to Docker Hub and npm.",
    https:
      "Could not reach the secure connection. Allow incoming TCP ports 80 and 443 in your hosting firewall, then retry.",
    package: "The Softbox runner release is unavailable. Please retry shortly.",
  })[code] ??
  "Server setup could not finish. Check the server is running and re-enter your SSH credentials to retry.";
