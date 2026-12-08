Fix OpenCode's completed edits failing to queue previews. Local completion-hook
requests now bypass proxy URL rewriting while provider and registry traffic keep
using the proxy. Publication verifies a native completed turn captures its source
and reaches the preview outbox, in addition to the real install/build checks.

Fix OpenCode being killed during dependency installation. Its terminal container
now has a bounded 2 GiB memory budget, and pnpm uses one extraction worker with
limited install concurrency. Publication verifies a real Tasks dependency install,
Vite build and TypeScript check through OpenCode's native shell while its TUI
stays running in the same container. Existing app edits are retained.

Fix OpenCode startup in the isolated terminal container. Its embedded OpenTUI
library needs executable mappings from /tmp; only OpenCode TUI containers now
allow this in their bounded temporary filesystem. Other harnesses and build
containers retain their existing mount restrictions. Runner publication now
checks the actual isolated OpenCode terminal before advertising the release.

OpenCode now opens its own native interactive CLI in the embedded terminal,
with per-app history, native commands, model selection, permissions, image
attachments and screen restoration on reconnect. It uses your OpenCode Zen API
key. Completed turns capture immutable app source for the existing preview and
health-check pipeline, without a second AI request. Existing custom OpenCode
chat history remains separate. Update the machine runner to enable this feature.
Native sessions must finish or exit before an owner-requested runner update.

Busy Codex terminals now renew their bounded traffic allowance before it runs
out, coalescing redraws into a fresh screen on the same connection. Heartbeats
and browser deadlines recover stalled attachments, lost renewal replies and
connections left behind by suspended tabs. Reconnect preserves the previous
screen and never resends user input. Timed-out updates retain a one-click
force-quit-and-retry action bound to the owner's new update revision.
App requests now queue behind that runtime's idle cleanup instead of failing
with a competing-runtime lock error. Separate runtimes remain locked out.

Long-running chats now reconnect from their saved screen without replaying old
ANSI output into the snapshot buffer. This prevents a reconnect loop once the
terminal history grows large.

Model-network tunnels now stay open while data is flowing. The former hard
two-minute cutoff is replaced by a five-minute inactivity timeout, preventing
long active Codex responses from being cut off by the local egress proxy.

Automatic promotion now supports migrations that only insert new records,
including INSERT … SELECT relationships. Existing records remain protected:
updates, deletes, replacements and indirect writes through triggers are rejected.
The runtime validates against current live data and applies each migration once.
Failed previews now show the pipeline as failed rather than remaining Running;
candidate artifacts remain available for coordinated recovery and retry.

Local pnpm package stores are excluded from native source hashing and preview
captures, like node_modules. Installing dependencies into .pnpm-store no longer
blocks Codex startup or exhausts the source capture limit. App source limits and
checks against unsafe links remain enforced for actual source files.

Browser image paste and the Attach image button now upload PNG, JPEG and WebP
references (up to 2 MB) into private per-app storage and attach them to the native
Codex draft. Images are not written into app source or submitted automatically.
Selected elements and regions are included when opening Chat as well as using
Done. Chat shows the added context; region context includes nearby UI text and
selectors. Multiline context uses native paste framing without submitting it.
Existing Codex chats can reconnect and renew access during active work and
background connection checks. Brief heartbeat outages preserve the view while
the existing credential verification grace remains in force.

Updates now has its own Settings sidebar item and an availability badge. When
an update is waiting for Codex, use Force quit Codex chats and update to close
all native chats on the machine. This interrupts their active work and lets the
requested update continue. App files, data and credentials stay in place.
Startup retries temporary runtime failures for up to one minute after restart.

Codex is updated to 0.164.0. Choose models and permissions in its native terminal;
Softbox's connection screen no longer needs a separate Codex model selection.
Sign in with ChatGPT or use an API key, then open an app's Codex terminal.
Updates to the bundled coding tools are installed through Settings → Updates.
Terminal access now renews without closing the socket every minute. Existing
sessions keep their screen and input while authentication is refreshed.

Codex can now install npm packages directly from any app's native CLI. Workspace
commands use the machine's configured package registry allowlist, including
registry.npmjs.org by default, with explicit npm proxy settings. Install this
runner update and start a new Codex session to enable package downloads.

Native Codex starts with Full Access by default. The permission settings are
saved per app and survive Codex and runner restarts; you no longer need to select
/permissions → Full Access each time. Existing explicit permission settings are
preserved. Other apps' source and SQLite snapshots remain read-only.

Codex opens its actual interactive CLI, pinned to 0.164.0, in the app panel.
Use native commands, approvals and /model. App sessions survive closing the panel,
refreshing the browser and reconnecting. Model changes retain the conversation.

From any app's native Codex chat, read your other apps' source and SQLite data
through /apps/index.json. App names map to read-only source folders and database
snapshots refreshed every 30 seconds. Ask, for example, how many contacts are in
CRM from Snake's chat. The current app stays writable and uses automatic previews.
Newly created apps appear when a new native Codex session starts.

Trust the single Softbox Stop hook in Codex's native hook review to enable
automatic previews. Completed edits are captured while the app container is
paused and built from a separate copy, without another AI request. Declining hook
trust disables automatic capture. Preview health checks still precede promotion.

Completed native captures can build even if an older edit was interrupted, while
the interrupted run and active version remain preserved. Brief control-plane
network outages no longer terminate native turns. Existing sessions retry
verification for up to 30 seconds; explicit access denial or a credential
disconnect still stops them immediately. New sessions require verification.

The custom Codex chat is retired. Existing app source and databases are preserved;
historical custom conversations are not migrated. Claude Code keeps its existing interface. Native conversations and settings stay private per app;
the connection's authentication file is shared across its native app sessions.

Choose Update and restart, Install on next restart, or Later in Settings.
Active work and native sessions drain before activation. Use the force-quit button
or quit native Codex with /quit to finish a requested restart. Failed startup
restores the previous runner.
Protocol 1, controller format 1 and runner metadata format 1 remain supported.
