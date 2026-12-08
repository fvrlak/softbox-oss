# SQLite runtime updates and recovery

Runtime releases replace code, not app records. Databases, promotion journals,
private version artifacts, previews and local recovery copies remain under
`<sandbox-root>/data/app-backends/`. The release archive excludes these directories
and database/sidecar/backup files. Staging cleanup only removes recognized release
directories; app unregistration and public artifact cleanup do not purge private data.

The candidate runtime checks every retained backend artifact's checksum and contract
before the release switch. Startup repeats that check before opening listeners.
Contract 1 requires Node >=24.14.0 <25. Phase 3 artifacts without explicit contract
metadata mean contract 1; new artifacts explicitly record that metadata. Contract 1 retains the original
digest format so earlier runtimes can still verify contract-1 bundles.
An incompatible or damaged artifact blocks startup instead of reseeding a database.
This conservative check includes inactive rollback versions. It never imports app
code or applies app migrations. Do not delete retained artifacts to bypass a failure;
restore the artifact or use a compatible platform release.

The runtime stops accepting requests and awaits current backend operations before
closing child processes. The release controller waits for the old runtime to exit;
a timeout aborts the switch. Existing live databases reopen with migration validation
only. An interrupted app promotion reconciles its retained journal on the next request.
A platform rollback does not roll back business records or the app migration ledger.
Actual Daytona stop/start and release checks remain phase 5.

## Private off-machine backups

Local pre-migration `backups/*.sqlite` files protect against migration mistakes.
They are on the same machine as live records and do not protect against machine
loss. The `sqlite:recovery` operator command supports a dedicated private S3 or R2
bucket outside the workspace. It does not provision storage or reuse the public
frontend artifact bucket. No external backup is enabled by default.

Configure these variables in a private operator environment file outside source,
with mode 0600. Do not place credentials in app environments or command arguments.

| Variable | Value |
| --- | --- |
| `SOFTBOX_BACKUP_ENDPOINT` | External HTTPS S3/R2 endpoint origin |
| `SOFTBOX_BACKUP_REGION` | AWS region, or `auto` for R2 |
| `SOFTBOX_BACKUP_BUCKET` | Dedicated existing private bucket |
| `SOFTBOX_BACKUP_ACCESS_KEY_ID` | Credential restricted to that bucket/prefix |
| `SOFTBOX_BACKUP_SECRET_ACCESS_KEY` | Matching secret |
| `SOFTBOX_BACKUP_ENCRYPTION_KEY` | Random 32-byte key encoded as 64 hex characters |
| `SOFTBOX_BACKUP_RETENTION_DAYS` | Positive number of days, e.g. `30` |
| `SOFTBOX_BACKUP_PRIVATE_OFF_MACHINE` | `true` only after verifying the target is private and outside the workspace |

Disable bucket public access/public domains. Grant only object read/write/delete
and prefix listing to the backup credential. The configuration acknowledgment is
an operator assertion, not an automated proof of bucket policy or physical location.
Preserve the encryption key independently of the workspace (for example in your
existing secrets manager). Losing it makes encrypted backups unrecoverable; keep
old keys when rotating and retain the object-key/key association in private records.

Backups use AES-256-GCM authenticated encryption. They include one consistent live
SQLite snapshot, its SHA-256 and table counts, identity/version metadata, and the
matching immutable backend/migrations. The database is read with SQLite's online
backup API, including committed WAL content; it is never copied as an open file.
An app lock excludes runtime requests/promotions while capturing the snapshot.
A busy lock or pending promotion fails explicitly; retry after resolving it.

Use the stable workspace/app IDs and active version ID/backend digest from the
central registry. The supplied artifact must match the database migration ledger.
The command does not change central metadata and does not attest that a manually
supplied same-schema version is the active one.

```bash
node --env-file=/secure/softbox-backup.env --import tsx worker/scripts/sqliteRecovery.ts backup \
  --data-root /home/daytona/softbox/data/app-backends \
  --workspace WORKSPACE_ID --app APP_ID --version ACTIVE_VERSION_ID --digest BACKEND_DIGEST
```

It reports the object key only after downloading the uploaded object, comparing its
hash, decrypting it and successfully restoring it to a separate temporary root.
Only then does retention remove expired objects with the exact workspace/app prefix
and recognized backup filenames; the newly verified object is always retained.
Upload or verification failure never starts retention. Deletion failure returns
failure and may leave extra old backups; the verified new backup remains. Public
artifacts, other apps and local pre-migration backups are never pruned by this command.
Bucket versioning or object-lock policies can retain deleted versions separately.

The command is deliberately operator-run. Schedule it using your existing trusted
scheduler, alert on nonzero exit, and record the last successful object key/time for
every app. A stopped workspace cannot run a scheduled capture. Set frequency according
to acceptable data loss; no automatic scheduling or fleet rollout is installed here.
This first implementation buffers encrypted archives and limits them to 128 MiB
(including base64 overhead); larger databases fail explicitly and need a streaming
backup implementation before relying on this procedure.

## Restore drill and live recovery

Create an existing private parent directory and choose a **new, nonexistent** child
root. The command refuses existing roots, including an empty directory. It verifies
workspace/app identity, authenticated encryption, SHA-256, SQLite integrity and
foreign keys, all table record counts, and immutable artifact checksums. Failed
verification removes only the root created by this operation. It never replaces
live storage, runs migrations or changes the active version.

```bash
node --env-file=/secure/softbox-backup.env --import tsx worker/scripts/sqliteRecovery.ts restore \
  --workspace WORKSPACE_ID --app APP_ID \
  --object-key softbox-backups/v1/WORKSPACE_ID/APP_ID/TIMESTAMP-UUID.sbbackup \
  --destination /secure/recovery/drill-2026-09-19
```

Inspect `restore-report.json` and the database at
`workspaces/<workspace>/apps/<app>/live/app.sqlite` inside that root. Verify known
business records using read-only, app-specific queries and exercise the matching
backend in an isolated recovery environment. A matching byte hash and record count
verify preservation; app-specific checks also establish that the selected recovery
point is the one intended. Record the object key, snapshot time, version/digest,
checks and result in private recovery evidence. No record contents belong in logs.

Before replacing live storage, explicitly approve the selected recovery point and
any loss of writes since that snapshot. Enter maintenance, drain jobs and backend
requests, stop the runtime, and retain the complete current private data root and
central version references. Recovery is an operator cutover, not an automatic
source rollback. Reconcile the selected version and migration ledger together;
never overwrite a newer database with an older snapshot while accepting traffic.
Bring the matching backend up under maintenance, verify known records and health,
and only then resume traffic. Keep the original data until the cutover is verified.
No live replacement command is included.

If `promotion.json` is present, first fix missing artifacts, connectivity, disk
capacity or backend health and retry through normal lifecycle reconciliation. The
journal and its local backup must be retained. Do not clear it or manually set the
central active version to bypass a failure. If the candidate itself cannot recover,
use an isolated restore and an explicit operator recovery/cutover; do not run down
migrations or restore an old local copy over newer writes automatically.

## Machine replacement

Before deleting an old workspace machine:

1. Enter maintenance and stop writes; keep the original machine and its data.
2. Capture and verify a final off-machine recovery point for every app. Resolve any
   pending promotion, or preserve its complete journal/backup/artifact set for recovery.
3. Transfer the **entire** persistent backend data root while the runtime is stopped,
   including live files/sidecars, previews, promotion journals, backups and artifacts.
   Use a private transfer and compare a checksum inventory. An individual app backup
   is not a full workspace-machine image and does not contain previews or journals.
4. Preserve stable workspace/app IDs and central active-version/backend digests.
   Restore app source and other workspace services through their separate procedures;
   app database bundles do not back up Convex, WorkOS, user source or public assets.
5. Run candidate compatibility checks on the replacement, then verify database
   integrity, counts, known records and backend health under maintenance. Confirm
   every central active version has the matching private artifact and database.
6. Switch routing, verify authenticated reads/writes and create a new verified backup.
   Only after successful verification and explicit deletion authorization may the old
   machine be deleted. Retain the prior recovery point according to policy.

No machine deletion, cloud provisioning, production release or fleet migration is
performed by these tools.

Driver reference: [Node 24 online backup API](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html#sqlitebackupsourceDb-path-options).
