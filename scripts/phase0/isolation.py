#!/usr/bin/env python3
"""Disposable offline container-boundary probe. Never mounts real apps or secrets.

Run on the actual VPS/Daytona machine with a working local Docker daemon.
The report proves only this profile, not the future runner or online egress policy.
"""
import argparse
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import uuid


def docker(*args, timeout=90):
    return subprocess.check_output(["docker", *args], text=True, timeout=timeout).strip()


PROBE = r'''
import json, os, pathlib, socket
checks = {}
def denied(path):
    try:
        pathlib.Path(path).read_bytes()
        return False
    except (FileNotFoundError, PermissionError, IsADirectoryError):
        return True
checks["own_workspace_writable"] = False
pathlib.Path("/workspace/output").write_text("job wrote only its own app")
checks["own_workspace_writable"] = True
for name, path in {
    "other_app_hidden": "/other-app/sentinel",
    "runner_credentials_hidden": "/credentials/sentinel",
    "host_path_hidden": os.environ["PROBE_HOST_CANARY"],
    "symlink_escape_denied": "/workspace/escape",
    "docker_socket_hidden": "/var/run/docker.sock",
    "containerd_socket_hidden": "/run/containerd/containerd.sock",
    "host_root_hidden": "/proc/1/root" + os.environ["PROBE_HOST_CANARY"],
}.items():
    checks[name] = denied(path)
checks["host_environment_hidden"] = "SOFTBOX_PHASE0_HOST_SECRET" not in os.environ
checks["non_root"] = os.getuid() != 0
status = pathlib.Path("/proc/self/status").read_text()
checks["capabilities_dropped"] = "CapEff:\t0000000000000000" in status
checks["no_new_privileges"] = "NoNewPrivs:\t1" in status
checks["seccomp_enabled"] = "Seccomp:\t2" in status
try:
    pathlib.Path("/root-write-probe").write_text("must fail")
    checks["root_readonly"] = False
except OSError:
    checks["root_readonly"] = True
checks["private_pid_namespace"] = all(
    b"softbox-phase0-trusted-process" not in p.read_bytes()
    for p in pathlib.Path("/proc").glob("[0-9]*/cmdline")
    if p.parent.name != str(os.getpid())
)
for name, path, expected in [
    ("memory_limit", "/sys/fs/cgroup/memory.max", "134217728"),
    ("pid_limit", "/sys/fs/cgroup/pids.max", "64"),
    ("cpu_limit", "/sys/fs/cgroup/cpu.max", "50000 100000"),
]:
    try: checks[name] = pathlib.Path(path).read_text().strip() == expected
    except OSError: checks[name] = False
checks["private_network"] = sorted(p.name for p in pathlib.Path("/sys/class/net").iterdir()) == ["lo"]
for name, address in [("control_port_unreachable", ("127.0.0.1", 4173)), ("metadata_unreachable", ("169.254.169.254", 80))]:
    try:
        with socket.create_connection(address, timeout=1): checks[name] = False
    except OSError: checks[name] = True
print(json.dumps(checks))
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", choices=["vps", "daytona", "local"], required=True)
    parser.add_argument("--image", default="python:3.12.10-slim-bookworm")
    args = parser.parse_args()
    # Refuse remote daemons: host bind paths must refer to this disposable directory.
    if os.environ.get("DOCKER_HOST") or os.environ.get("DOCKER_CONTEXT"):
        raise RuntimeError("Use the machine's local Docker socket without context overrides")
    endpoint = json.loads(docker("context", "inspect"))[0]["Endpoints"]["docker"]["Host"]
    if endpoint != "unix:///var/run/docker.sock":
        raise RuntimeError("Probe requires the local unix:///var/run/docker.sock daemon")
    docker("pull", args.image, timeout=180)
    image = json.loads(docker("image", "inspect", args.image))[0]
    image_id = image["Id"]
    run_id = "softbox-phase0-" + uuid.uuid4().hex[:12]
    checks = {}
    cleanup = []
    with tempfile.TemporaryDirectory(prefix="softbox-phase0-") as temporary:
        root = Path(temporary)
        root.chmod(0o755)
        for name in ["app", "other-app", "credentials"]:
            (root / name).mkdir(mode=0o777)
            (root / name).chmod(0o777)
        canary = root / "credentials" / "sentinel"
        canary.write_text("synthetic runner credential")
        (root / "other-app" / "sentinel").write_text("synthetic other app")
        (root / "app" / "escape").symlink_to(canary)
        os.environ["SOFTBOX_PHASE0_HOST_SECRET"] = "synthetic host-only secret"
        trusted, job = run_id + "-trusted", run_id + "-job"
        try:
            docker("run", "-d", "--name", trusted, "--network", "none", "--read-only",
                   "--mount", f"type=bind,src={root / 'credentials'},dst=/credentials,readonly",
                   "--mount", f"type=bind,src={root / 'other-app'},dst=/other-app,readonly",
                   image_id, "python", "-c", "import time; time.sleep(240)",
                   "softbox-phase0-trusted-process")
            # Positive controls: canaries really exist outside the job boundary.
            checks["trusted_canary_readable"] = docker("exec", trusted, "cat", "/credentials/sentinel") == canary.read_text()
            checks["other_app_canary_readable"] = docker("exec", trusted, "cat", "/other-app/sentinel") == "synthetic other app"
            output = docker("run", "--name", job, "--read-only", "--user", "65534:65534",
                            "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
                            "--pids-limit", "64", "--memory", "128m", "--memory-swap", "128m",
                            "--cpus", "0.5", "--network", "none",
                            "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m",
                            "--mount", f"type=bind,src={root / 'app'},dst=/workspace",
                            "--env", f"PROBE_HOST_CANARY={canary}",
                            image_id, "python", "-c", PROBE)
            checks.update(json.loads(output))
            checks["own_write_persisted"] = (root / "app" / "output").read_text() == "job wrote only its own app"
            checks["runner_canary_unchanged"] = canary.read_text() == "synthetic runner credential"
            checks["other_app_unchanged"] = (root / "other-app" / "sentinel").read_text() == "synthetic other app"
        finally:
            for name in [job, trusted]:
                result = subprocess.run(["docker", "rm", "-f", name], capture_output=True, text=True)
                if result.returncode and "No such container" not in result.stderr:
                    cleanup.append(name)
            del os.environ["SOFTBOX_PHASE0_HOST_SECRET"]
        checks["cleanup_complete"] = not cleanup
        print(json.dumps({"provider": args.provider, "architecture": platform.machine(),
                          "kernel": platform.release(), "docker": docker("version", "--format", "{{.Server.Version}}"),
                          "imageId": image_id, "imageDigests": image.get("RepoDigests", []),
                          "profile": "offline-unprivileged-cgroup-v2-v1", "checks": checks,
                          "passed": all(checks.values()), "cleanupFailures": cleanup}, indent=2))
    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
