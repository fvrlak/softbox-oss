# Operating portable Softbox

The desktop/API lives on Vercel, identity in WorkOS and coordination in Convex.
App files, data, services and AI/feature credentials live on the chosen machine.
One active machine per workspace is supported. Switching machines does not move
apps, data or credentials. Run local development against the dedicated development
Convex database only; use staging for hosted checks.

## Setup, pairing and credentials

Follow [SETUP.md](../SETUP.md) for local development and hosted configuration.
New users choose **Set up machine**, then complete the two-tab setup: Machine
is required and waits for a ready runner; AI harness is optional. Daytona key
validation and machine creation share one action. VPS setup uses the existing
SSH installer. **Set up later** opens the included apps without enabling AI app
creation or code edits; connect a harness later in Settings → Harnesses.
Progress survives refresh. Existing configured workspaces are not forced through
the wizard. Automatic onboarding
verifies machine identity and installs prepared Tasks and Mini CRM copies without
an AI request. Their sample data is fictional. Open either app, or use Create app;
first-edit suggestions wait for explicit submission and a connected harness/model.
The existing retro BIOS/boot screen reports real connection, readiness, starter
installation and app-loading steps. Retry resumes installation. Deleted starter
records are permanent tombstones; normal boot/update must not resurrect them.

Automatic VPS setup requirements and network/certificate recovery are in
[VPS onboarding](vps-onboarding.md). Advanced owner installation and manual
pairing are in the [runner installation contract](../hosted/runner/README.md).
Manual pairing requires verifying the displayed fingerprint. Invitations expire
and redeem once. Settings can revoke the machine; its old token immediately loses
hosted access. Disconnected local work cannot be killed through Convex. Do not
pair a replacement until the old machine is stopped and its app data is accounted
for. Existing apps remain bound to their original machine.

Settings → Harnesses stores credentials through an encrypted machine-verified
channel. Regular users connect Codex with an OpenAI API key; it becomes active
automatically. Choose its model and permissions inside the native terminal.
Account sign-in is disabled by default. To enable it for one verified WorkOS
subject in staging, set `SOFTBOX_STAGING_ACCOUNT_LOGIN_OWNER` in the staging Convex
deployment. Production always requires API-key enrollment. New runners also validate the trusted grant's
action and device-login policy after decryption. Existing runners retain their
owner-controlled update path; hosted releases never restart them. The wizard
activates an available harness model after the machine reports the connection;
Settings offers explicit model selection for Claude Code. OpenCode connects with
a Zen API key and uses its native interactive CLI in the same terminal surface as
Codex. Choose its model and permissions there. Existing machines need the signed
runner update; older runners show an update message when opening OpenCode.
Claude Code uses an Anthropic key. Provider/model
availability comes from the harness. Unsupported selections fail instead of
falling back. Native conversations persist per app and credential revision; native model changes
keep the conversation. Changing harness or credentials uses a separate session.
Settings → Feature connections separately configures Images, Voice and GitHub.
Generated app icons remain workspace assets. Disconnect/revoke a provider key at
its provider as well when rotating credentials; machine revocation alone does not
invalidate the provider's key. Credentials are excluded from hosted usage records.

Daytona infrastructure credentials are a separate encrypted hosted connection,
needed to start a stopped sandbox. They are not AI credentials. Daytona offers
start/stop/restart when configured; VPS offers runner restart, while the owner
controls server power through their hosting provider. An offline VPS needs manual
power/network recovery. No hosted power integration is implied.

## Networking and supported software

Browser → Convex → runner carries durable jobs and bounded progress. The runner
initiates connections; Convex claims and leases remain authoritative. Browser →
Softbox API → machine carries authenticated app traffic. VPS requires public IPv4,
HTTPS on port 443 and working DNS/TLS; private/mixed DNS destinations, redirects
and caller-selected targets fail. Daytona retains its authenticated preview gateway.
App routes/grants enforce workspace, machine, app and version ownership.

Protocol 1 and controller/metadata format 1 releases remain supported under the
[release window and recovery contract](runner-updates.md). Hosted releases do
not activate machine updates. Settings offers Update and restart, Install on next
restart, or Later. Restart here means runner restart. The controller drains work,
verifies signed images, probes readiness and retains the prior release for rollback.
A ten-minute drain timeout resumes admission without killing an edit. The dedicated
10 GB acceptance VPS required package-cache cleanup to meet the 2 GiB free-space
update minimum; provision the recommended 25 GiB or more for dependable headroom. Never prune
rollback images or delete an update journal to bypass failed recovery.

Software rollback restores Softbox software/configuration only. It cannot undo an
app edit, restore a database or choose an earlier app version. The machine owner
backs up app source/assets, dependencies, app configuration, published artifacts,
service volumes and external databases; credentials need separate private backups.
Take consistent database backups using the chosen database's tools. Restoring app
data is an explicit owner operation independent of runner rollback. User-selected
external services must retain their own identity, credentials, volumes and backup
policy through runner updates.

## Workspace limits and pause policy

`worker/src/shared/operationalLimits.ts` is the baseline. Hosted limits apply to
supported older runners too; new artifact guards apply on later explicit builds
with the new runner. Updates do not validate or rebuild existing apps.

| Resource | Limit per workspace |
| --- | --- |
| Pending jobs / concurrent jobs | 32 / 2; one edit per app |
| Submissions | 20/minute and 200/UTC day, including recovery submissions |
| Successful claims | 60/minute; repeat claims are not charged again |
| Activity/stage updates | 240/minute; activity payloads additionally 2 MB/minute |
| Stored activity chunks | 8 MB per new run, plus bounded labels/metadata |
| Machine forwarding grants | 120/minute and 20,000/UTC day |
| Provider-facing API calls | 240/minute and 20,000/UTC day; metrics 12/minute |
| Forwarded traffic | 10 GB/UTC day |
| JSON request / machine response | 24 KB / 4 MB |
| New frontend artifacts | 4 MB/object, 100 MB/candidate, at most 4,096 objects |
| Prompt / build log / state / source metadata | 24 KB / 64 KB / 128 KB / 512 KB |

Fixed-window counters commit in the same transaction as admission. Minute/day
buckets are distinct even at midnight. Request admission reserves the maximum
request+response bytes before contacting a machine. Successful server settlement
refunds unused bytes exactly once in the original day; lost settlement and
transport failures retain the reservation. This conservatively accounts failed
traffic without allowing parallel API instances to exceed the budget. Proxy
failures and job failures have aggregate counters. Counters never include prompts,
request bodies, paths, credentials, raw provider errors or endpoint URLs.

Exhaustion automatically rejects new work for that resource until its window
resets. Forwarding returns HTTP 429 with Retry-After; Convex work reports an explicit
workspace limit. Limits do not power off machines, force-kill active jobs or change
active apps. Excessive progress can fail reporting; retained source and the lease
interruption/Repair path remain available. Queue/concurrency exhaustion waits for
work to finish. Health/app traffic is also subject to its forwarding budget.
Authentication/session and usage inspection remain available during a quota pause.

Owner-authenticated `GET /api/usage` or `operations:usage` reports current daily
counters, selected machine readiness/version and limits. Internal `operations:fleet`
paginates machine readiness/versions for operators; paginate through every page
before reporting fleet totals. A workspace's request/submission counters identify
activity without storing additional personal identifiers. Failed attempts denied
before admission are represented only by sanitized hosted error events, not billed
traffic counters. Monitor Vercel 429/503 rates and Convex quota errors alongside
these accepted-operation counts.

An hourly, paginated, bounded retention sweep expires usage counters after 35 days
and terminal job/run diagnostics after 30 days. It asynchronously deletes activity
chunks. Interrupted jobs pinned for repair remain. Apps, app versions, artifacts,
source metadata, service data and starter tombstones never expire. Candidate number
reservations survive history deletion. Activity history pages cap at 50 entries;
claim queries use workspace/status indexes and app job lookups use app/status indexes.

## Hosted costs and provider budgets

Owner choice on 2026-10-01: **$50/month for Vercel and $50/month for Convex**.
The owner confirmed these settings were saved in both provider dashboards on
2026-10-01. This is owner-confirmed configuration; no API readback or triggered
notification test was available. Use the intended Softbox teams only.

For [Vercel Spend Management](https://vercel.com/docs/spend-management), set the
On-Demand Budget to $50 and enable web/email alerts (50%, 75%, 100%). It measures
team metered overage, excluding seats/add-ons; notification/pause checks are delayed.
The built-in automatic pause affects every production project on a team and does
not stop preview deployments. The chosen baseline is **alerts only for provider
billing, automatic workspace admission pauses as above**. Do not enable a team-wide
production shutdown as part of a staging acceptance test. If the owner chooses a
provider-wide hard pause later, document affected projects and recovery separately.

For Convex, configure a $50 monthly spending warning in the intended team's billing
settings and verify notification recipients. Deployment resource usage limits
are distinct from monetary team limits: see [Convex usage limits](https://docs.convex.dev/production/usage-limits).
Do not substitute a function-call threshold and label it a $50 spending cap.
Record effective thresholds and readback, excluding payment details, in acceptance.

Vercel/Convex budgets do not cap Daytona, VPS, AI, feature APIs, DNS or external
services. Users pay for those resources and configure their own alerts/limits.
Forwarding uses hosted bandwidth and functions; app storage is machine-local in
the portable runtime. Account/provider billing lag prevents any promise of an
exact dollar ceiling. Scaling and multi-machine migration remain follow-up work.

VPS live CPU/memory/disk performance metrics are currently unsupported. The
authenticated performance endpoint returns 501 with an explicit explanation; the
panel stops polling for that open session. Reopening it retries so a newly selected
supported machine can provide readings. Owner usage counters and admission limits
remain available on both providers.
