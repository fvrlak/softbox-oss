# Read other apps from native Codex

Native Codex starts in the current app at `/workspace`. It can also read the
source and SQLite data of the owner's other registered apps on that machine.
The machine-authenticated app catalog defines access; leftover storage folders
do not grant access. Chat histories and connection credentials remain separate.

Native Codex defaults to Full Access inside its app container. Softbox seeds
`approval_policy = "never"` and `sandbox_mode = "danger-full-access"` in the
app's persistent `CODEX_HOME/config.toml` when those settings are absent, and no
longer overrides them with startup flags. Existing explicit permission settings
and named permission profiles are preserved. These defaults survive both Codex
and runner restarts. The container still enforces read-only access to other apps.

`/apps/index.json` maps app names and stable IDs to readable paths, for example:

```text
/workspace/                 current app, writable
/apps/crm/source/           CRM source, read-only
/apps/crm/data/app.sqlite   CRM data snapshot, read-only
```

Codex can inspect the source to understand the schema, then use `node:sqlite`
with `new DatabaseSync(path, { readOnly: true })` to answer a user request.
No app-specific API or app changes are required for this inspection.

The coordinator uses SQLite's online backup mechanism so snapshots contain
committed WAL records and exclude uncommitted transactions. It refreshes them
every 30 seconds and replaces files atomically. `snapshotAt` records when each
snapshot completed. Reopen a SQLite connection to see a replaced snapshot.
Missing or unreadable databases are listed explicitly; a failed refresh removes
the old snapshot rather than presenting stale data as current.

The source catalog is established at native session startup. Newly created apps
appear in a new native session. Source mounts read the existing app directories;
databases are snapshots outside source and build artifacts. The current app's
Stop hook and preview-before-promotion flow remain unchanged. Other app source
and data cannot be modified through these read mounts.

Session close deletes its snapshots. Runner startup removes views abandoned by
a crash. This feature requires the runner release containing this change;
deploying the website alone does not change an existing runner.
