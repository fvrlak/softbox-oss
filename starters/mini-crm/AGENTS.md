# Mini CRM

This is an ordinary standalone Vite app with a SQLite backend. Keep domain logic in src/App.tsx and server/backend.ts; keep src/adapter/shellAdapter.tsx thin. Hosted requests use ctx.api and candidate preview storage. Business data belongs in SQLite, never publishState. Preserve existing data and applied migrations; add new migrations for explicit edits. Sample rows are fictional and initialized once by migration 0001. Never reseed them on boot. Run pnpm build and pnpm exec tsc --noEmit.
