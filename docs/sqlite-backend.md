# Local app backend foundation (contract 1)

Phase 1 provides a local reusable backend and development fixture. It does not
change app creation, registration, hosted routing, version promotion or releases.
Run `pnpm dev:sqlite-fixture`; see [the fixture](../fixtures/sqlite-notes/README.md).

## Runtime and packaging

Use Node **24.14.0**, pinned in `.node-version` and GitHub Actions. The backend
rejects versions outside `>=24.14.0 <25`. Local verification used v24.14.0.
The existing Daytona instructions specify Node 24, but provisioning does not pin
or install Node. After the user authorized starting staging, its existing runtime
reported **v24.16.0**; an in-memory SQLite query succeeded and `backup` was available.
This falls within the supported range. No new code was deployed. Production was
not started or checked; verify its runtime before a later authorized release.
The compatibility command is:

```sh
node --input-type=module -e 'import { DatabaseSync, backup } from "node:sqlite"; console.log(process.version); const db = new DatabaseSync(":memory:"); console.log(db.prepare("SELECT 1 AS ok").get()); console.log("backup:", typeof backup); db.close();'
```

The driver is built-in `node:sqlite`; there is no native addon to download or
rebuild. It remains experimental in Node 24, so the exact tested runtime is pinned.
The implementation uses `DatabaseSync`, bound parameters and `backup`, documented
in [Node's official SQLite API](https://nodejs.org/api/sqlite.html). The online
backup API includes committed WAL contents; an ordinary filesystem copy is not
safe while SQLite is open. The TypeScript child entry runs through the existing
`tsx` dependency. Hosted immutable packaging and supervision belong to Phase 3.

## Trusted binding and process contract

`worker/src/appBackend/runner.ts` accepts a trusted `BackendLaunch`:

- `binding`: absolute dedicated `dataRoot`, stable `workspaceId` and opaque `appId`.
- `sourceRoot`, `modulePath`, `migrationsDirectory`: absolute source/artifact paths;
  data must be outside the source root, and artifacts inside it.
- `initialize`: explicit permission to create a missing database, false by default.

The database path is
`<dataRoot>/workspaces/<workspaceId>/apps/<appId>/live/app.sqlite`.
Slugs and display names have no role. IDs reject traversal and delimiters; existing
symlinks, hard-linked database files and unsafe SQLite sidecars are rejected.
The fixture uses a fixed ignored local root, not a hosted root or an environment
variable. Reusable consumers configure their own separate root; when using the
low-level database API directly, call `assertSeparateDataRoot` against source and
release directories. Filesystem checks prevent accidental aliases, not a malicious
same-owner process racing filesystem operations.

An app module default-exports `AppBackend` with `contractVersion: 1` and explicit
GET/POST operations. Each operation has a path, an input parser and a synchronous
handler receiving its bound database. Throw `InputError` for validation failures.
Use prepared statements with bound parameters (see `server/backend.ts`); never
interpolate browser values into SQL. Keep queries and transactions short. No SQL,
filesystem path, workspace selector or database selector is accepted over HTTP.
Contract 1 uses exact `/api/...` routes without query strings.

The child receives only `NODE_ENV=development`; provider secrets, `NODE_OPTIONS`
and the parent's environment are not inherited. Binding/configuration arrives over
IPC. The loopback listener requires a random per-process bearer capability,
injected by the local Vite proxy and never sent to browser code. The proxy blocks
cross-origin browser requests. This local capability is not hosted workspace
authentication; that is Phase 3. Apps still share their owner's filesystem access.

Requests are limited to 16 KiB JSON, with five-second body/header limits and a
one-second SQLite busy timeout. Handlers are synchronous and trusted app code;
these limits do not interrupt an infinite JS loop or an expensive running SQL
query. Process-level per-request supervision is future hosted work. There is no
CORS allowance. Unknown routes return 404, invalid input 400, absent process
capability 403, lock contention 503 and database errors 500 with sanitized codes.

SIGTERM/SIGINT or parent disconnect stops accepting requests, drains existing
requests and closes SQLite. The parent allows seven seconds before forcing exit.
Startup has a ten-second readiness timeout. Ordinary shutdown does not delete or
reinitialize data. Automatic restarts/idle expiry are deferred to hosted supervision.

## Schema and recovery primitives

Database opens enable WAL, foreign keys, FULL synchronous writes and a bounded
busy timeout. Missing databases fail normal opens; explicit creation retries retain
records. Corrupt, full, locked, read-only and I/O failures surface as database errors;
there is no memory, browser-storage or central Convex fallback.

Migration files use unique `NNNN_name.sql` filenames. One immediate transaction
applies pending migrations and stores SHA-256 checksums in `_softbox_migrations`.
Failures roll back the pending batch. Removed, reordered or changed applied files
fail startup. Migration SQL is trusted source but cannot contain transaction or
connection-control keywords: the runner owns the transaction. This conservative
first contract does not support trigger bodies. Concurrent startup serializes on
SQLite's lock, with bounded failure and a safe retry. Phase 1 does not classify
schema changes for live promotion: do not run it against live hosted databases.

`snapshotDatabase(db, destination)` uses Node's online backup API while the source
is open, then runs `PRAGMA integrity_check`. The trusted destination must be absolute, normalized and new;
it will not overwrite existing backups. Backup files receive private permissions.
A failed backup removes the incomplete destination. Test coverage verifies committed
WAL records, exclusion of another connection's uncommitted transaction and source
writes retained after the snapshot. Finish any transaction on the source connection before starting the backup, and
close the source only after the awaited backup completes. Backups are local recovery copies, not off-machine disaster recovery.

Business records belong only in SQLite; shell `publishState` remains for small UI
state. SQLite binaries, sidecars and the development data directory are Git-ignored.
Only source and migrations may enter source/version artifacts or prompts. This
phase has no backend artifact collection path; immutable packaging, preview copies,
live migration backups and rollback coordination remain later work.

## Verification

`worker/test/appBackend.test.ts` covers real HTTP writes and process restarts,
app/workspace separation, capabilities and input/path rejection, minimal child
environment, creation retries, corruption preservation, migration rollback/checksums,
lock bounds, foreign keys and consistent WAL snapshots. Run:

```sh
pnpm exec vitest run worker/test/appBackend.test.ts
pnpm typecheck
pnpm test
pnpm build:sqlite-fixture
pnpm run doctor
```

Local browser smoke verification covers save/reload and failed-save input retention.
Hosted authentication, Daytona database persistence, previews,
promotion, runtime replacement and external backup restore are not established by
these local checks.

## Default starter (phase 2)

`pnpm new-app my-app` copies the maintained `starters/react-sqlite` source,
allocates a stable app ID and initializes storage. Then use
`pnpm --dir apps/my-app dev` for the frontend and backend together, or
`pnpm --dir apps/my-app build` for the browser build. These commands use the
repository's pinned tooling and lockfile. No upstream create-vite download is
needed for the default starter. Explicit alternative templates remain frontend-only
and print that automatic SQLite wiring is unsupported.

A retry with the same slug reuses the original ID and preserves data, edits and
custom AGENTS.md. A new slug receives a new database. The local database root is
`.softbox/sqlite-development`, namespaced by the canonical workspace path hash and
stable app ID; renaming display metadata does not change database identity.

The optional config declaration is `backend: { contractVersion: 1,
entry: "server/backend.ts", migrations: "migrations" }`. Registration validates
its version and relative paths. Existing frontend-only registrations are unchanged.
The generic wrapper refuses to overwrite a SQLite adapter, and preserves custom
agent instructions even when regenerating frontend wrapper files.

Hosted creation uses the same scaffold and explicitly initializes the stable app
database before registration. Retries preserve records; registered SQLite apps
cannot be force-reseeded. Ordinary edits go through preview/promotion.

The Create App dialog takes an optional **Icon** brief, using the app name when
empty. Before the first build and seed, the workspace calls OpenAI's Images API
(`gpt-image-2.5-flare`, 1024×1024 PNG, medium quality) directly and saves the
returned image to `src/assets/desktop-icon.png`, referenced by `softbox.config.json`.
The first published version already includes that icon. No Codex job or chat
thread is started, and the welcome screen and SQLite example remain unchanged
until the user submits a request in app chat.

Save an OpenAI API key in **Connections**; icon generation needs that key even
when chat uses developer Codex OAuth. The workspace decrypts the owner's key
server-side, independently of chat mode. Local development uses `OPENAI_API_KEY`.
Submitting creation closes the dialog and adds a pulsing **Creating…** tile to
the desktop without opening the app switcher. The shell polls creation status
while image generation and seed run in the workspace process, showing the
generated icon as soon as it is available. The tile becomes clickable only when
creation completes and the app list includes its active version. Failed tiles
offer **Retry**; interrupted polling resumes the same operation. Creation keeps
running if the user opens another app. Image errors prevent publishing a fallback icon; retrying
preserves starter data and reuses a completed image without another paid call.
If the runtime restarts, check the app list and retry with the same slug if the
app is missing. Existing apps are not automatically regenerated.

## Hosted versions and routing

The Vercel allowlist and workspace gateway accept only registered app/version IDs
under `/__softbox/app-backend/<app-id>/<version-id>/`. WorkOS authenticates the
owner, Convex scopes the registration to their workspace, and the gateway checks
the runtime capability, owner and workspace. Mutations require the existing origin
checks. Operations support GET/POST JSON, at most 12 KB requests, bounded timeouts
and at most 1 MB responses. Database paths and process capabilities never reach
the browser. No public SQL endpoint is provided.

`ctx.api.request('/api/notes', options)` binds mount to either `live` or `preview`.
A stale live version is rejected after promotion. A preview continues using its
snapshot even when that same version becomes active. The old frontend-only mount
contract remains supported. Backend candidates must report browser health before
automatic promotion; the backend is independently health-checked by the runtime.
Keep GET `/api/health` read-only and return `{ connected: true }` only after a
successful database query.

Backend bundles and ordered SQL migrations are retained privately at
`<sandbox-root>/data/app-backends/artifacts/<digest>/`. Their digest also covers
frontend artifact hashes, and is recorded in both the manifest and Convex version.
Files are published atomically, read-only and verified before launch. They are not
served by the browser artifact proxy. Processes never run editable source.
Business storage uses the same root, under
`workspaces/<workspace-id>/apps/<stable-app-id>/live/app.sqlite`,
`previews/<version-id>/app.sqlite` and `backups/<uuid>.sqlite`.
Changing a display name/slug does not change these paths.

The supervisor starts a loopback child on demand with a minimal environment,
checks database health, shuts down idle children after five minutes, and drains
children at runtime shutdown. A crashed child restarts on the next request.
Per-app kernel locks serialize operations, including creation and promotion across
runtime processes. Concurrent operations can receive a retryable conflict.

## Promotion and recovery states

Preview uses Node SQLite's online backup API, then migrates only that copy.
Promotion checks the live version/schema fingerprint against the preview, drains
live requests, takes a consistent backup and records a durable promotion journal.
It applies migrations transactionally to **current live data**, health-checks the
candidate there, and compare-and-swaps central active metadata. The preview copy
is never used to replace live data.

Automatic promotion permits additive schema changes (new tables, non-unique
indexes and added columns) and append-only `INSERT`/`INSERT OR IGNORE` migrations.
`INSERT … SELECT` can link new records to existing ones. The runtime validates
these changes on a copy of current live data before applying them transactionally.
SQLite authorization rejects updates and deletes of existing rows, writes through
triggers or views, virtual-table writes and implicit replacement constraints.
`REPLACE`, updating upserts, destructive statements, new triggers/views and unique
indexes remain unsupported. Migration-ledger checks prevent record inserts from
repeating after restart. Applied migration edits/removals still fail checksum
validation; removing a migration is not a data rollback.

`promotion.json` records the previous/candidate artifact IDs and backup path. On
restart or a lost activation response, the next API request/promotion attempt
reconciles that journal, revalidates/reapplies transactional migrations, health-checks
and confirms central metadata before serving live traffic. If migration, health or
central access still fails, requests return an explicit error with the journal and
backup retained. They do not silently restore an old snapshot over newer writes.
This state requires retry after resolving the failure or operator recovery; restore
and recovery commands are phase 4 work. Never hand-edit live records from a generation
job. A stale preview requires a fresh candidate/version for validation.

## Retention and release boundary

This first implementation retains private version bundles, previews, backups and
live databases indefinitely. Idle shutdown removes processes, not files. There is
no automatic disk garbage collection yet: operators must budget disk accordingly.
Deleting a version, hiding/unregistering an app or the existing public artifact
purge does **not** delete these private files. Unregistration denies subsequent API
access through the registry. Data purging requires a separate explicit operator
operation after all sessions/processes stop; no app deletion implies consent to it.

Local integration tests verify hosted routing and version coordination. Real WorkOS,
Daytona stop/start and release validation remain phase 5. Phase 4 adds [runtime compatibility checks and encrypted backup/restore tooling](sqlite-recovery.md); external target configuration and a real off-machine drill remain unverified. Local backup files
are not disaster recovery.

Driver reference: [Node 24 SQLite backup API](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html#sqlitebackupsourceDb-path-options).
