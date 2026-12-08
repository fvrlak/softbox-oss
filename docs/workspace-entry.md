# Hosted workspace entry

Open `https://app.softbox.ai` for production or `https://staging.softbox.ai` for
staging. Vercel serves the desktop and WorkOS signs users in even while Daytona
is stopped. Convex verifies workspace ownership and coordinates start/stop;
Vercel forwards authenticated runtime and artifact requests to the assigned
private Daytona sandbox.

## Use it

1. Sign in with your environment's WorkOS account. Production supports email
   codes and passwords; staging accounts and passwords are separate.
2. Connect your Daytona API key if it has not already been provisioned. The
   existing owner's production connection was validated during setup.
3. Click **Start workspace**, then **Open desktop** once it is ready.
4. Connect an OpenAI API key before creating apps or submitting AI tasks.
   Opening the desktop does not require an OpenAI key. Production does not
   offer or accept developer Codex OAuth.
5. Create or edit a standalone Vite app. Codex runs asynchronously in Daytona;
   candidate versions use the normal preview and health checks before promotion.
6. Stop the workspace after testing. Auto-stop remains enabled at 15 minutes.

Public signup remains disabled. WorkOS identity, Convex ownership and runtime
checks prevent unassigned users from accessing another workspace. Provider keys
are encrypted server-side and are not included in browser bundles. Signing out
does not delete app state or provider connections.

## Operation

Use [SETUP.md](../SETUP.md), [WorkOS and BYOK](workos-byok.md),
[staging releases](staging-releases.md) and
[production promotion](production-releases.md) for configuration and releases.
The Cloudflare entry Worker, Access application and their deployment command
have been retired. Cloudflare remains the DNS host; the marketing site is unchanged.

App creation is bounded and coordinated with deployments. The creation log is
`/home/daytona/softbox/data/logs/create-app.log`. A starter becomes available first;
the agent's candidate follows the preview/promotion pipeline. Inspect the desktop
and job status before retrying a creation request that timed out.
