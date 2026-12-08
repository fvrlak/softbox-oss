#!/usr/bin/env python3
"""Loopback-only HTTPS transport fixture; not a Softbox runtime or pairing API."""
import argparse
import hmac
import http.server
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--token-file", required=True)
    args = parser.parse_args()
    token = Path(args.token_file).read_text().strip()
    if len(token) < 32:
        raise ValueError("Use a fresh synthetic token of at least 32 characters")

    class Gateway(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass  # Never log request headers/bodies, including failed authentication.

        def do_GET(self):
            if not hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + token):
                self.send_response(401)
                self.end_headers()
                return
            if self.path != "/healthz":
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(b'{"ok":true,"fixture":"softbox-phase0"}')

    http.server.ThreadingHTTPServer(("127.0.0.1", 4173), Gateway).serve_forever()


if __name__ == "__main__":
    main()
