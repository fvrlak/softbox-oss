# Push-to-talk navigation

Hold the microphone button, speak, and release to send a command. The panel
shows the transcript as you speak. Keyboard users can focus the microphone and
hold Space or Enter. You can also expand the panel and type a command.

Examples: “open Calendar”, “switch to Snake”, “close this app”, “restart the
computer”, and “shut down the computer”. Closing uses the existing return-to-
desktop confirmation. Restart and shutdown require a button confirmation.
Say one command at a time. Voice navigation cannot delete apps.

With an editable app open, say “ask the selected harness to make this app darker” or “add a
search box to this app”. Chat opens with the original transcript added to your
draft, preserving any text already there. Review or correct the wording, then
press Send to use the normal preview workflow. Jev only selects the
`edit_app` route and current app; it does not generate the prompt. Requests for
another app ask you to open that app first. Several edits can form one draft,
but mixing an edit with navigation or power control asks for clarification.

Connect an optional TypeSafe key in Settings → Feature connections → Voice.
Setup is encrypted in the browser to the paired machine after fingerprint
verification. Only ciphertext passes through Convex. The runner stores the key
privately and sends requests to TypeSafe; Vercel and Convex never receive the key.
Disconnecting removes the active local key. Historical machine backups follow
the owner's retention policy. Voice operations require an online machine.

Transcription uses the browser's Web Speech API, which is not supported in every
browser. Chrome normally uses an online speech-recognition service. Softbox
does not store audio. The transcript and owned app names are sent through the
authenticated Softbox API to the runner, then to TypeSafe's pinned Jev 1.13.0 model. No app contents
are sent. The browser service may have its own data handling policies.

Escape, losing window focus, closing the panel, changing apps, or a machine
operation cancels pending recognition and routing. Recording is bounded to 20
seconds. Only finalized speech is dispatched, after recording ends and the
button has been released (or the recording limit is reached).

The runner derives the app catalog from the authenticated workspace and the browser rejects
stale focus. Model output selects only an allowlisted action and app; ordinary
application code executes it. Uncertain, unknown, and multiple-command results
ask for clarification. Initial thresholds are confidence >= 0.8, selected
probability >= 0.85, and multi-action probability <= 0.2. These are conservative
starting values, evaluated against 23 live phrases; they are not a general
accuracy guarantee. Automated tests cover recognition lifecycle, cancellation,
authorization, routing validation, power confirmation, and draft preservation
without automatically submitting the draft. Real microphone and
browser transcription quality still require user testing.

For the selected harness drafts, the extra-operation check specifically asks whether navigation
or power control is also requested. Phrases like “in Snake app tell the selected harness to
change bg to red” describe a single draft, regardless of uncertainty in the
generic multiple-action check. The target app must already be open.
