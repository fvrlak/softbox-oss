import { useEffect, useState } from "react";
import { api } from "./api";
type Contact = { id: number; name: string; company: string; email: string };
type Deal = {
  id: number;
  title: string;
  contact_id: number;
  value: number;
  stage: string;
};
const money = (value: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
export default function App({
  onHealthy,
  onError,
}: {
  hosted?: boolean;
  onHealthy?: () => void;
  onError?: () => void;
}) {
  const [data, setData] = useState<{ contacts: Contact[]; deals: Deal[] }>({
    contacts: [],
    deals: [],
  });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    setData(await api("crm"));
    setLoaded(true);
    onHealthy?.();
  }
  useEffect(() => {
    void refresh().catch(() => {
      setError(
        "Could not load your CRM. Retry when your machine is connected.",
      );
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
          <span className="eyebrow">Good relationships, clear next steps</span>
          <h1>Mini CRM</h1>
          <p>A small home for your contacts and deals.</p>
        </div>
        <p className="sample">
          Fictional people, companies and deals.
          <br />
          Sample values are in USD.
        </p>
      </header>
      <div className="metrics">
        <div className="metric">
          Contacts<strong>{data.contacts.length}</strong>
        </div>
        <div className="metric">
          Open pipeline
          <strong>
            {money(
              data.deals
                .filter((d) => !["Won", "Lost"].includes(d.stage))
                .reduce((sum, d) => sum + d.value, 0),
            )}
          </strong>
        </div>
        <div className="metric">
          Won
          <strong>
            {money(
              data.deals
                .filter((d) => d.stage === "Won")
                .reduce((sum, d) => sum + d.value, 0),
            )}
          </strong>
        </div>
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
      {!loaded && <p role="status">Loading CRM…</p>}
      <section className="panel">
        <h2>Contacts</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Company</th>
                <th>Email</th>
              </tr>
            </thead>
            <tbody>
              {data.contacts.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{c.company}</td>
                  <td>{c.email}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3>Add a contact</h3>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            if (
              await change(
                "contacts/add",
                Object.fromEntries(new FormData(form)),
              )
            )
              form.reset();
          }}
        >
          {["name", "company", "email"].map((name) => (
            <label key={name}>
              {name[0].toUpperCase() + name.slice(1)}
              <input
                name={name}
                type={name === "email" ? "email" : "text"}
                required
                maxLength={200}
              />
            </label>
          ))}
          <button disabled={busy || !loaded}>Add contact</button>
        </form>
      </section>
      <section className="panel">
        <h2>Deals</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Deal</th>
                <th>Value</th>
                <th>Stage</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.deals.map((d) => (
                <tr key={d.id}>
                  <td>
                    {d.title}
                    <small>
                      {data.contacts.find((c) => c.id === d.contact_id)?.name}
                    </small>
                  </td>
                  <td>{money(d.value)}</td>
                  <td>
                    <select
                      aria-label={`Stage for ${d.title}`}
                      value={d.stage}
                      disabled={busy}
                      onChange={(e) =>
                        void change("deals/stage", {
                          id: d.id,
                          stage: e.target.value,
                        })
                      }
                    >
                      {["Lead", "Qualified", "Proposal", "Won", "Lost"].map(
                        (s) => (
                          <option key={s}>{s}</option>
                        ),
                      )}
                    </select>
                  </td>
                  <td>
                    <button
                      className="quiet"
                      aria-label={`Delete ${d.title}`}
                      disabled={busy}
                      onClick={() => void change("deals/delete", { id: d.id })}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {loaded && data.deals.length === 0 && (
          <p>No deals yet. Add your first opportunity.</p>
        )}
        <h3>Add a deal</h3>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const fields = Object.fromEntries(new FormData(form));
            if (
              await change("deals/add", {
                ...fields,
                value: Number(fields.value),
                contact_id: Number(fields.contact_id),
              })
            )
              form.reset();
          }}
        >
          <label>
            Deal name
            <input name="title" required maxLength={200} />
          </label>
          <label>
            Contact
            <select name="contact_id" required>
              {data.contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Value (USD)
            <input
              name="value"
              type="number"
              min="0"
              max="1000000000"
              step="1"
              required
            />
          </label>
          <button disabled={busy || !loaded || !data.contacts.length}>
            Add deal
          </button>
        </form>
      </section>
    </main>
  );
}
