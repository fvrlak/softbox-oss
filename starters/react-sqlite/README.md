# Softbox SQLite starter

From the repository root: `pnpm new-app my-app`. Then `pnpm --dir apps/my-app dev`
starts Vite and the isolated SQLite backend together at http://127.0.0.1:4180.
Use the repository's pinned Node 24 runtime and installed pnpm dependencies.
Run `pnpm --dir apps/my-app build` for the browser build.

The welcome screen shows the logo and live SQLite status, checking database health
and the notes table. The notes API remains available as a starting point for app
data. Records survive reloads and restarts. Unavailable storage never falls back
to memory or localStorage.

Edit `src/App.tsx`, `src/api.ts`, `server/backend.ts` and `migrations/`. To add a
field/table, add a new numbered SQL migration and validated operations, following
the parameterized notes INSERT example. Never rewrite an applied migration.
See generated AGENTS.md for development database paths and preview rules.

Database identity uses the stable app ID and a workspace namespace, not its name.
Records are outside app source in the repository's ignored .softbox directory.
Inspect only the selected development database using node:sqlite; don't put records
in prompts. Copying this starter copies source/schema, never records. Retry the same
new-app command after fixing a failure; it preserves source, instructions and data.

Hosted mount supplies a version-bound API client. The adapter reports health only
after real database queries. Candidate API calls use a separate snapshot; promotion
migrates the current live database and preserves writes made since preview started.
Automatic migrations support new tables, non-unique indexes and nullable columns.
The mandatory GET /api/health operation returns `{ connected: true }` only after a
successful database query. Keep it read-only.

Existing frontend-only apps still use the ordinary wrapper. Backend artifacts,
preview copies and records stay on the workspace machine. No off-machine backup
is configured by this starter. Runtime recovery/backup tooling and hosted staging
validation are separate release gates; see `docs/sqlite-backend.md`.
