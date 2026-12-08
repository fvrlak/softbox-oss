#!/usr/bin/env python3
"""Verify the disposable gateway through public HTTPS, without printing its token."""
import argparse
import hashlib
import json
from pathlib import Path
import socket
import ssl
import urllib.error
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hostname", required=True)
    parser.add_argument("--token-file", required=True)
    parser.add_argument("--expect-offline", action="store_true")
    args = parser.parse_args()
    if not args.hostname or any(c not in "abcdefghijklmnopqrstuvwxyz0123456789-." for c in args.hostname):
        raise ValueError("Use a DNS hostname, not a URL")
    token = Path(args.token_file).read_text().strip()

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args):
            return None

    opener = urllib.request.build_opener(NoRedirect)

    def request(path, credential=None, https=True):
        req = urllib.request.Request(("https://" if https else "http://") + args.hostname + path)
        if credential:
            req.add_header("Authorization", "Bearer " + credential)
        try:
            response = opener.open(req, timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            return response.status, response.headers, response.read(4096)

    checks = {}
    with socket.create_connection((args.hostname, 443), timeout=15) as stream:
        with ssl.create_default_context().wrap_socket(stream, server_hostname=args.hostname) as secure:
            certificate = secure.getpeercert()
            fingerprint = hashlib.sha256(secure.getpeercert(binary_form=True)).hexdigest()
            checks["public_ca_and_hostname_verified"] = True
    if args.expect_offline:
        checks["stopped_gateway_returns_unavailable"] = request("/healthz", token)[0] == 502
    else:
        checks["unauthenticated_denied"] = request("/healthz")[0] == 401
        checks["wrong_token_denied"] = request("/healthz", "synthetic-wrong-token")[0] == 401
        status, headers, body = request("/healthz", token)
        checks["authenticated_health"] = status == 200 and json.loads(body) == {"ok": True, "fixture": "softbox-phase0"}
        checks["response_not_cached"] = headers.get("Cache-Control") == "no-store"
        checks["unknown_route_denied"] = request("/unknown", token)[0] == 404
        # No credential is sent over plaintext HTTP, even for this synthetic fixture.
        status, headers, _ = request("/healthz", https=False)
        checks["http_redirects_to_same_host_https"] = status in (301, 308) and headers.get("Location") == "https://" + args.hostname + "/healthz"
    print(json.dumps({"hostname": args.hostname, "checks": checks, "passed": all(checks.values()),
                      "certificate": {"sha256": fingerprint, "issuer": certificate["issuer"],
                                      "expires": certificate["notAfter"]}}, indent=2))
    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
