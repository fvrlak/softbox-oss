# Softbox runtime contract

Read this before wrapping a new app.

## What the current worker expects

The current worker resolves wrapped apps by scanning `/apps/*/softbox.config.json`.

The app must be registered there.

The worker then expects:

- `src/entry.tsx`

The worker build path bundles:

- `src/entry.tsx` for the browser runtime
- `src/defaultState.ts` for initial state evaluation

This means a new app folder in `/apps` is not enough by itself.

## What the shell expects

The shell runtime expects a module that exports:

- `mount(ctx)`
- `unmount()`

The mount context includes:

- `root`
- `initialState`
- `publishState(next)`
- `reportHealthy()`
- `reportError(error)`

The wrapper must bridge those callbacks into the app.

## Default state expectations

`src/defaultState.ts` should export JSON-safe initial state.

Safe values:

- strings
- numbers
- booleans
- null
- arrays
- plain objects

Unsafe values:

- functions
- DOM nodes
- React elements
- class instances
- server-only objects

## Recommended structure

Prefer:

- standalone app core
- thin shell adapter

Do not make the adapter the center of the app.

## Good fit for wrapping

Good fit:

- browser-first React app
- Vite app
- app with clear client-side state
- app that can mount into a plain DOM root

Bad fit without extra porting:

- Next.js app that depends on App Router behavior
- server-rendered app
- app that depends on API routes or server actions
- app that assumes framework-owned runtime instead of a plain browser entry

## Honest rule

If the app is not a browser-first app that can be mounted by a thin adapter, say that directly.

Do not fake compatibility.

## SQLite starter

The maintained starter lives in starters/react-sqlite. Default new-app creation uses
it and initializes local storage idempotently. A backend declaration contains
contractVersion: 1, entry: server/backend.ts, migrations: migrations. It is optional;
frontend-only apps continue using the existing wrapper. Do not remove a backend
declaration to bypass backend coordination. Hosted API calls are version-bound
through ctx.api.request; do not reportHealthy for an unusable backend.

Preserve custom AGENTS.md, standalone startup, migrations and the app-local icon.
Keep validated handlers and parameterized SQL in server/, business data in SQLite,
and only lightweight UI state in publishState. Never copy data into a scaffold or
rewrite applied migrations. Candidate work must use preview storage, never live
records. Code rollback is not data rollback. See starters/react-sqlite/README.md.
