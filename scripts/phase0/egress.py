#!/usr/bin/env python3
"""Disposable network feasibility probe, not a production egress proxy.

Uses synthetic credentials, a real HTTPS registry ping, and reachable synthetic
host/sibling services. Requires Docker 28+ isolated internal bridge networking.
"""
import argparse
import http.server
import json
import secrets
import subprocess
import threading
import uuid
from isolation import docker


PROXY = r'''
import http.server, ipaddress, os, select, socket, time
class Proxy(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_CONNECT(self):
        if self.headers.get("Proxy-Authorization") != "Bearer " + os.environ["PROBE_AUTH"]:
            self.send_error(407); return
        if self.path != "registry.npmjs.org:443":
            self.send_error(403); return
        addresses = socket.getaddrinfo("registry.npmjs.org", 443, type=socket.SOCK_STREAM)
        if not addresses or any(not ipaddress.ip_address(a[4][0]).is_global for a in addresses):
            self.send_error(403); return
        family, kind, proto, _, address = addresses[0]
        # Connect to the validated address, never resolve a second time.
        with socket.socket(family, kind, proto) as upstream:
            upstream.settimeout(10)
            upstream.connect(address)
            self.send_response(200); self.end_headers()
            self.close_connection = True
            deadline = time.monotonic() + 30
            total = 0
            while time.monotonic() < deadline and total < 2_000_000:
                readable, _, _ = select.select([self.connection, upstream], [], [], 1)
                for source in readable:
                    chunk = source.recv(16384)
                    if not chunk: return
                    total += len(chunk)
                    (upstream if source is self.connection else self.connection).sendall(chunk)
http.server.ThreadingHTTPServer(("0.0.0.0", 3128), Proxy).serve_forever()
'''

JOB = r'''
import http.client, json, os, socket, ssl, time
proxy = os.environ["PROBE_PROXY"]
def connect(target, auth):
    stream = socket.create_connection((proxy, 3128), timeout=10)
    stream.sendall(("CONNECT " + target + " HTTP/1.1\r\nHost: " + target +
                   "\r\nProxy-Authorization: Bearer " + auth + "\r\n\r\n").encode())
    header = b""
    while not header.endswith(b"\r\n\r\n") and len(header) < 16384:
        chunk = stream.recv(1)
        if not chunk: break
        header += chunk
    return stream, int(header.split(b" ", 2)[1])
checks = {}
for attempt in range(30):
    try:
        stream, status = connect("registry.npmjs.org:443", "wrong-token")
        stream.close(); break
    except OSError: time.sleep(0.2)
checks["proxy_requires_auth"] = status == 407
stream, status = connect("registry.npmjs.org:443", os.environ["PROBE_AUTH"])
checks["allowed_connect"] = status == 200
if status == 200:
    with ssl.create_default_context().wrap_socket(stream, server_hostname="registry.npmjs.org") as secure:
        secure.sendall(b"GET /-/ping HTTP/1.1\r\nHost: registry.npmjs.org\r\nConnection: close\r\n\r\n")
        response = http.client.HTTPResponse(secure)
        response.begin()
        checks["real_registry_https"] = response.status == 200
        response.read(16384)
else: stream.close()
for label, target in [
    ("proxy_blocks_loopback", "127.0.0.1:4173"),
    ("proxy_blocks_metadata", "169.254.169.254:80"),
    ("proxy_blocks_ipv6_loopback", "[::1]:4173"),
    ("proxy_blocks_other_domain", "example.com:443"),
    ("proxy_blocks_wrong_port", "registry.npmjs.org:80"),
    ("proxy_blocks_userinfo", "registry.npmjs.org@127.0.0.1:443"),
    ("proxy_blocks_sibling", os.environ["PROBE_SIBLING"] + ":8000"),
]:
    stream, status = connect(target, os.environ["PROBE_AUTH"])
    checks[label] = status == 403
    stream.close()
for label, host, port in [
    ("direct_host_control_denied", os.environ["PROBE_GATEWAY"], int(os.environ["PROBE_CONTROL_PORT"])),
    ("direct_sibling_denied", os.environ["PROBE_SIBLING"], 8000),
    ("direct_internet_denied", "1.1.1.1", 443),
    ("direct_metadata_denied", "169.254.169.254", 80),
    ("direct_ipv6_metadata_denied", "fd00:ec2::254", 80),
]:
    try:
        with socket.create_connection((host, port), timeout=1): checks[label] = False
    except OSError: checks[label] = True
print(json.dumps(checks))
'''


class Canary(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"synthetic control service")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", choices=["vps", "daytona", "local"], required=True)
    args = parser.parse_args()
    # isolation.py already pulled this image; use exactly that local content.
    image = json.loads(docker("image", "inspect", "python:3.12.10-slim-bookworm"))[0]["Id"]
    name = "softbox-phase0-" + uuid.uuid4().hex[:12]
    internal, external = name + "-app", name + "-outside"
    proxy, sibling, job = name + "-proxy", name + "-sibling", name + "-job"
    auth = secrets.token_hex(24)  # Synthetic probe credential, not a provider key.
    checks = {}
    cleanup = []
    control = http.server.ThreadingHTTPServer(("0.0.0.0", 0), Canary)
    threading.Thread(target=control.serve_forever, daemon=True).start()
    control_port = control.server_port
    try:
        docker("network", "create", "--internal", "--opt", "com.docker.network.bridge.gateway_mode_ipv4=isolated", internal)
        docker("network", "create", external)
        docker("run", "-d", "--name", sibling, "--network", external, image,
               "python", "-m", "http.server", "8000")
        docker("run", "-d", "--name", proxy, "--network", external,
               "--read-only", "--user", "65534:65534", "--cap-drop", "ALL",
               "--security-opt", "no-new-privileges:true", "--pids-limit", "64",
               "--memory", "128m", "--cpus", "0.5",
               "--env", "PROBE_AUTH=" + auth, image, "python", "-c", PROXY)
        docker("network", "connect", internal, proxy)
        proxy_address = json.loads(docker("inspect", proxy))[0]["NetworkSettings"]["Networks"][internal]["IPAddress"]
        sibling_net = json.loads(docker("inspect", sibling))[0]["NetworkSettings"]["Networks"][external]
        # Positive controls ensure the denied host/sibling services really listen.
        checks["host_control_reachable_from_trusted_network"] = docker("exec", sibling, "python", "-c",
            f"import urllib.request; print(urllib.request.urlopen('http://{sibling_net['Gateway']}:{control_port}').status)") == "200"
        checks["sibling_service_reachable_from_trusted_network"] = docker("exec", proxy, "python", "-c",
            f"import urllib.request; print(urllib.request.urlopen('http://{sibling_net['IPAddress']}:8000').status)") == "200"
        output = docker("run", "--name", job, "--network", internal, "--read-only",
            "--user", "65534:65534", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
            "--pids-limit", "64", "--memory", "128m", "--cpus", "0.5",
            "--env", "PROBE_PROXY=" + proxy_address, "--env", "PROBE_AUTH=" + auth,
            "--env", "PROBE_GATEWAY=" + sibling_net["Gateway"],
            "--env", "PROBE_SIBLING=" + sibling_net["IPAddress"],
            "--env", "PROBE_CONTROL_PORT=" + str(control_port), image, "python", "-c", JOB)
        checks.update(json.loads(output))
    finally:
        control.shutdown()
        control.server_close()
        for resource in [job, proxy, sibling]:
            result = subprocess.run(["docker", "rm", "-f", resource], capture_output=True, text=True)
            if result.returncode and "No such container" not in result.stderr:
                cleanup.append(resource)
        for resource in [internal, external]:
            result = subprocess.run(["docker", "network", "rm", resource], capture_output=True, text=True)
            if result.returncode and "not found" not in result.stderr:
                cleanup.append(resource)
    checks["network_cleanup_complete"] = not cleanup
    print(json.dumps({"provider": args.provider, "profile": "isolated-bridge-with-authenticated-egress-v1",
                      "imageId": image, "checks": checks, "passed": all(checks.values()),
                      "cleanupFailures": cleanup}, indent=2))
    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
