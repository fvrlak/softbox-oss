# Automated production releases

Production uses the same Vercel project as staging, with Production-scoped
variables. The production branch is `main`.

After the staging deployment and user-flow checks pass, fast-forward `main` to
that exact commit and push it:

```bash
git fetch origin
git switch main
git merge --ff-only origin/staging
git push origin main
```

Moving `main` is the explicit production release step. GitHub Actions requires
a successful staging release of that SHA, checks the code, updates the production
backend when needed, then requests a new Vercel build with production credentials.
The Vercel build also requires the same SHA in the live staging manifest and a
passing unauthenticated session check. A squash or merge commit with a new SHA
must first be deployed on staging.

The workflow checks the production manifest, unauthenticated session rejection,
and WorkOS client/callback. Check the affected authenticated user flow after
release. See [staging releases](staging-releases.md) for credentials, retries and
rollback limitations.

This releases the hosted desktop/API and compatible Convex functions only. User
runners update independently through their owners' saved choices. The separately
dispatched runner workflow promotes the identical signed staging descriptor and
checks the exact tested/live staging commit. See [runner updates](runner-updates.md).
