# WorkOS and machine-local credentials

WorkOS authenticates the hosted Softbox owner. Convex derives workspace ownership
from that identity; machines pair with an expiring, single-use owner grant and
receive revocable machine-scoped credentials. The hosted API verifies ownership
before forwarding an app request to its registered Daytona or VPS machine.
The runner independently verifies the scoped request grant.

Set up coding harnesses and feature connections through Settings. The browser
verifies the paired machine key, encrypts credentials to that key and sends the
ciphertext through the setup channel. The runner validates the bound grant,
consumer, expiry and replay state before committing to its private local store.
Provider keys are never stored as plaintext in Convex, Vercel or app/job payloads.
Codex, Claude Code and OpenCode keep native model/authentication choices; changing
harness or credential context starts a separate session unless native safe reuse
is supported. Use OpenAI credentials for Images, TypeSafe for Voice and the
selected provider credentials for the coding harness.

Daytona lifecycle credentials are infrastructure connections, independently
encrypted in hosted storage. They allow waking a stopped sandbox and are kept
separate from machine-local AI keys. A VPS supports runner restart; server power
requires its hosting provider or manual access.

See [machine operations](machine-operations.md) and
[runner updates](runner-updates.md) for setup and recovery.
