#!/bin/sh
set -eu
cd /opt/softbox-install
# Serialized on the machine too: a retried HTTP/action request must not build or
# replace the coordinator concurrently. No app directories are touched here.
exec 9>/tmp/softbox-install.lock
flock -n 9 || exit 0
test ! -f installed.json || exit 0
rm -f failed
trap 'touch failed' EXIT
docker build --target runner -t softbox-runner:onboarding .
docker build --target toolchain -t softbox-toolchain:onboarding .
runner_image=$(docker image inspect softbox-runner:onboarding --format '{{.Id}}')
toolchain_image=$(docker image inspect softbox-toolchain:onboarding --format '{{.Id}}')
python3 install.py --provider daytona --runner-image "$runner_image" --toolchain-image "$toolchain_image" > installed.json.next
mv installed.json.next installed.json
trap - EXIT
