import { useEffect, useState } from "react";
import { api } from "./api";
type Task = { id: number; title: string; status: string };
export default function App({
  onHealthy,
  onError,
}: {
  hosted?: boolean;
  onHealthy?: () => void;
  onError?: () => void;
}) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [title, setTitle] = useState("");
  const [filter, setFilter] = useState("All");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    const result = await api<{ tasks: Task[] }>("tasks");
    setTasks(result.tasks);
    setLoaded(true);
    onHealthy?.();
  }
  useEffect(() => {
    void refresh().catch(() => {
      setError("Could not load tasks. Retry when your machine is connected.");
      onError?.();
    });
  }, []);
  async function change(path: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await api(path, body);
      await refresh();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <main>
      <header>
        <div>
          <span className="eyebrow">A little focus, every day</span>
          <h1>Tasks</h1>
          <p>Make room for what matters.</p>
        </div>
        <p className="sample">
          Includes fictional sample tasks.
          <br />
          Make this space your own.
        </p>
      </header>
      <div className="metrics">
        {["To do", "In progress", "Done"].map((status) => (
          <div className="metric" key={status}>
            {status}
            <strong>{tasks.filter((t) => t.status === status).length}</strong>
          </div>
        ))}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}{" "}
          <button
            className="quiet"
            onClick={() =>
              void refresh()
                .then(() => setError(""))
                .catch(() => setError("Still unavailable. Try again."))
            }
          >
            Retry
          </button>
        </p>
      )}
      <section className="panel">
        <h2>Your next step</h2>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (await change("tasks/add", { title })) setTitle("");
          }}
        >
          <label className="grow">
            Task
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              required
              placeholder="What needs doing?"
            />
          </label>
          <button disabled={busy || !loaded}>Add task</button>
        </form>
      </section>
      <section className="panel">
        <header>
          <h2>My tasks</h2>
          <label>
            Show
            <select value={filter} onChange={(e) => setFilter(e.target.value)}>
              {["All", "To do", "In progress", "Done"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        </header>
        {!loaded ? (
          <p role="status">Loading tasks…</p>
        ) : (
          <ul>
            {tasks
              .filter((t) => filter === "All" || t.status === filter)
              .map((task) => (
                <li key={task.id}>
                  <span className="grow">{task.title}</span>
                  <select
                    aria-label={`Status for ${task.title}`}
                    value={task.status}
                    disabled={busy}
                    onChange={(e) =>
                      void change("tasks/status", {
                        id: task.id,
                        status: e.target.value,
                      })
                    }
                  >
                    {["To do", "In progress", "Done"].map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                  <button
                    className="quiet"
                    aria-label={`Delete ${task.title}`}
                    disabled={busy}
                    onClick={() => void change("tasks/delete", { id: task.id })}
                  >
                    Delete
                  </button>
                </li>
              ))}
          </ul>
        )}
        {loaded &&
          !tasks.some((t) => filter === "All" || t.status === filter) && (
            <p>No tasks here yet. Add one above.</p>
          )}
      </section>
    </main>
  );
}
