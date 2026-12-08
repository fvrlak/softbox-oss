# Machine performance

Hosted Softbox has a Task Manager shortcut on the desktop and an activity icon
in the app dock. The same panel is available in Settings → System.

The panel reads live metrics from the signed-in owner's Daytona sandbox every
five seconds while visible. It shows CPU usage relative to allocated vCPU,
memory used and its limit, disk space used and its limit, and queued/running
Codex jobs. Disk space is capacity, not I/O speed. Reported memory cache is shown
separately. Graphs collect up to five minutes of samples while the panel is open;
they do not invent readings for missing intervals or load stored history.

Closing the panel or hiding the browser tab cancels outstanding reads and stops
polling. Failures preserve the last sample with an error and timestamp. Opening
Task Manager never starts a stopped machine. The authenticated, read-only
`GET /__softbox/performance` endpoint resolves the sandbox through the owner's
encrypted Daytona connection, ignores client-provided sandbox IDs, and disables
caching. Provider credentials stay on the server.

These measurements can reveal resource pressure during builds or agent work.
They do not measure browser rendering, the user's computer, or network latency,
which can also cause visible lag. Local development keeps its existing System
details panel rather than querying a hosted environment.

The metrics use Daytona's
[`Sandbox.getMetricsLatest()`](https://www.daytona.io/docs/en/typescript-sdk/sandbox/)
API. API tests cover authentication, owner selection, stopped machines, provider
failure and partial job status. Panel tests cover polling, cancellation, stale
readings, duplicate samples and invalid data.

VPS live resource metrics are unsupported by the current machine adapter. The
endpoint returns 501 with an explicit explanation, and the panel disables refresh
and stops polling until reopened. This does not affect owner usage counters or
quota enforcement on VPS.
