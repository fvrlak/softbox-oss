> Historical prototype procedure. Phase 10 removed the fixed-layout fixture
> updater and its commands. Use ordinary app edits/build/preview/promotion for
> hosted changes; retain the standalone wrapper/build tools for local apps.
> See [current recovery](development-recovery.md).

# Staging app source updates

Runtime releases preserve all workspace apps, source and data. Git changes under
`apps/` are not applied by the staging push workflow. The designated fixture is
currently Snake (`app_c5056a44`); other apps are preserved. Production source and
template updates remain separate opt-in work, never part of runtime deployment.

Deploy the runtime and Convex functions containing this command through the
normal staging workflow first. Start staging explicitly if it is asleep, then
choose a full Git commit available in this checkout:

```bash
pnpm daytona:start -- staging
pnpm app:update -- staging --commit <40-character-SHA> --app snake
```

The command reads committed Git blobs, including binary assets. It does not read
local app edits. It acquires the same maintenance lock as runtime releases and
wake/create operations. If a job or Redis callback is active, it refuses and can
be retried when work finishes. It never creates or replaces a sandbox.

An update is allowed when current source matches the baseline recorded by the
last explicit update. Without a baseline, current source must match the selected
commit. Any difference, including an agent edit or added asset, causes refusal.
To intentionally replace edited fixture source, use the separate reset command:

```bash
pnpm app:reset-fixture -- staging --commit <40-character-SHA> --app snake
```

Reset replaces fixture **source only** and preserves saved app data. It first
backs up the complete app directory plus the Convex app record, saved state,
version records and source records. It does not run destructive seed/reset APIs.
The backup is private to the sandbox at:

```
/home/daytona/softbox/data/app-backups/<operation-id>/
  source/       complete source copy, including local configuration
  data.json     app record, saved data, versions and Convex source records
  update.json   chosen commit, prior baseline and reset mode
  original/     original directory retained after the source switch
```

Keep these backups private: local app configuration and saved data may be
sensitive. Existing immutable artifacts remain in MinIO.

Dependencies and bundles are prepared in a sibling candidate directory. Local
configuration and generated directories are retained; they are not supplied by
Git. The command uploads a version with pending runtime health and reports the
selected commit, candidate version, backup path and preserved apps. Open Snake
in staging to run the normal shell preview and health checks before promotion.
The update command does not promote the candidate or reset saved state.

A dependency/build/upload failure leaves the original source, active version
and saved data intact. Artifact manifests use a unique path per attempt, so
partial uploads cannot poison a later retry. If publication has an uncertain
outcome or restoring source fails, the command retains maintenance and prints
the operation ID and backup location. Do not blindly retry or release that lock:
inspect the candidate in Convex and the source in the sandbox first. On confirmed
publication, keep the candidate source; on confirmed non-publication, restore
`original/` (or `source/`) to `repo/apps/snake`. Preserve the failed directory for
inspection. The private `data/app-source-snake.json` holds the last source
baseline; an absent/outdated baseline safely requires another explicit reset.
Only release `deployment:release` with the reported operation and runtime token
after source and candidate records agree. A data restore is a separate reviewed
operation; normal source recovery does not write `data.json` back to Convex.

Stop staging after testing:

```bash
pnpm stop -- staging
```

## Runtime and workspace roots

`SOFTBOX_RUNTIME_ROOT` points at the selected immutable runtime release.
`SOFTBOX_WORKSPACE_ROOT` points at the persistent workspace containing `apps/`.
Both default to the working directory for local development. The hosted launcher
sets them to its current release and `/home/daytona/softbox/repo`, respectively.
Discovery, new-app destinations and agent working directories use the workspace;
bundling resolves shared dependencies from the runtime. Existing release app
symlinks are retained for backward compatibility, but discovery no longer relies
on those links.
