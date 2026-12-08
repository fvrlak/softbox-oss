export function StarterPreviews() {
  return (
    <section aria-label="Starter app previews" className="mt-6 space-y-3">
      <p>
        Your desktop starts with two editable apps. Open them without an AI
        connection.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <article
          className="rounded-lg border border-current/30 p-4"
          aria-label="Tasks preview"
        >
          <h2 className="mb-3 font-bold">Tasks</h2>
          <p className="mb-2 text-xs">TO DO · IN PROGRESS · DONE</p>
          <ul className="space-y-2 text-sm">
            <li>◒ Plan the imaginary studio launch</li>
            <li>○ Sketch a sample welcome page</li>
            <li>✓ Choose a fictional team name</li>
          </ul>
          <p className="mt-3 text-xs">Keep tasks and track progress.</p>
        </article>
        <article
          className="rounded-lg border border-current/30 p-4"
          aria-label="Mini CRM preview"
        >
          <h2 className="mb-3 font-bold">Mini CRM</h2>
          <p className="mb-2 text-xs">2 CONTACTS · $6,600 OPEN PIPELINE</p>
          <ul className="space-y-2 text-sm">
            <li>Alex Rowan · Northstar Studio</li>
            <li>Sam Vale · Juniper Works</li>
            <li>Website refresh · Proposal · $2,400</li>
          </ul>
          <p className="mt-3 text-xs">
            Manage contacts, deals and a dashboard.
          </p>
        </article>
      </div>
      <p className="text-xs">
        Previews use fictional sample data. Your own copies are installed once
        your machine is ready. You can change or delete either app.
      </p>
    </section>
  );
}
