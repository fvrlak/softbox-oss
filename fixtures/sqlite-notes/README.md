# Local SQLite notes fixture

From the repository root, with Node 24.14.0 and dependencies installed:

```sh
pnpm dev:sqlite-fixture
```

Open <http://127.0.0.1:4180>. Save a note, reload, stop with Ctrl+C, run the
command again, and check that the note remains. The command starts Vite and a
separate Node backend; it loads no environment files and needs no Convex,
Docker, WorkOS or provider credentials. Both listeners bind to loopback.

This is a Phase 1 development fixture, not a hosted app or the default scaffold.
It intentionally has no shell wrapper or registration. Existing apps are unchanged.

- `src/main.ts`: UI and JSON API calls, with visible errors and input retention.
- `server/backend.ts`: contract 1 handlers, input validation and parameterized SQL.
- `migrations/0001_notes.sql`: initial schema; append a new numbered migration
  when changing schema. Never rewrite an applied migration or delete records to
  resolve a schema mismatch.
- Data: `.softbox/sqlite-development/workspaces/local-development/apps/app_sqlitenotes01/live/app.sqlite`
  relative to the repository root. The ignored data directory is outside this
  fixture and survives process restarts. The stable ID determines identity.

The launcher explicitly initializes the database idempotently. Other consumers
must open with `initialize: false` (the default) to fail if the expected database
is absent. Copying this source directory does not copy notes. `pnpm build:sqlite-fixture`
builds the frontend only; it does not bundle database records or create a hosted
release. Root `pnpm typecheck` includes the frontend and backend.

See [the backend contract and storage documentation](../../docs/sqlite-backend.md)
for migration, backup and process behavior. This fixture does not provide hosted
authentication, preview/promotion, off-machine backup or hostile-code isolation.
