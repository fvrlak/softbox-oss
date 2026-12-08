import { HarnessConnection, type Consumer } from "./HarnessConnection";
import { useState } from "react";
import { useQuery } from "convex/react";
import { request } from "./hostedRequest";
import "./ConnectionSettings.css";

export function ConnectionSettings({
  section = "all",
  onOpenUpdates,
}: {
  section?: "all" | "machines" | "harnesses" | "features";
  onOpenUpdates?: () => void;
}) {
  if (import.meta.env.VITE_WORKOS_AUTH !== "1") return null;
  return (
    <HostedConnectionSettings
      section={section}
      onOpenUpdates={onOpenUpdates}
    />
  );
}
function HostedConnectionSettings({
  section,
  onOpenUpdates,
}: {
  section: string;
  onOpenUpdates?: () => void;
}) {
  const status = useQuery("connections:status" as any, {});
  if (!status) return <p role="status">Loading connections…</p>;
  return (
    <Connections
      status={status}
      section={section}
      onOpenUpdates={onOpenUpdates}
    />
  );
}

function Connections({
  status,
  section,
  onOpenUpdates,
}: {
  status: any;
  section: string;
  onOpenUpdates?: () => void;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function action(path: string, method: string, input?: unknown) {
    setBusy(true);
    setMessage("");
    try {
      const result = await request(path, method, input);
      setMessage("Saved.");
      return result;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Connection failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="connection-settings">
      {(section === "all" || section === "machines") && (
        <>
          <h3 className="font-medium">Daytona infrastructure</h3>
          {(["daytona"] as const).map((provider) => (
            <form
              key={provider}
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const key = new FormData(form).get("key");
                form.reset();
                void action("/api/connections", "POST", { provider, key });
              }}
              style={{ marginBottom: 20 }}
            >
              <label>
                Daytona API key —{" "}
                {status[provider] ? "connected" : "not connected"}
                <br />
                <input
                  name="key"
                  type="password"
                  autoComplete="off"
                  required
                  placeholder="Paste API key"
                />
              </label>{" "}
              <button disabled={busy} type="submit">
                Validate and {status[provider] ? "replace" : "save"}
              </button>{" "}
              {status[provider] && (
                <button
                  disabled={busy}
                  type="button"
                  onClick={() =>
                    void action("/api/connections", "DELETE", { provider })
                  }
                >
                  Disconnect and delete
                </button>
              )}
            </form>
          ))}
          <p>
            Daytona is a hosted infrastructure connection used to start and stop
            your machine. VPS machines do not need this connection.
          </p>
        </>
      )}
      {status.workspace &&
        (section === "all" ||
          section === "harnesses" ||
          section === "features") && (
          <ConnectionPicker
            features={section === "features"}
            onOpenUpdates={onOpenUpdates}
          />
        )}

      {status.workspace && section === "all" && <ConnectionPicker features />}
      <p role="status">{busy ? "Checking connection…" : message}</p>
      <button
        disabled={busy}
        onClick={() =>
          void action("/auth/logout", "POST").then((result) => {
            if (result?.url) window.location.assign(result.url);
          })
        }
      >
        Sign out
      </button>
    </section>
  );
}

function ConnectionPicker({
  features,
  onOpenUpdates,
}: {
  features: boolean;
  onOpenUpdates?: () => void;
}) {
  const machine = useQuery("credentialSetup:status" as any, {});
  const [chosen, setSelected] = useState<Consumer | null>(null);
  const selected: Consumer =
    chosen ?? (features ? "images" : (machine?.execution?.harness ?? "codex"));
  const options: Consumer[] = features
    ? ["images", "voice", "github"]
    : ["codex", "claude-code", "opencode"];
  return (
    <div className="space-y-4">
      {!features &&
        machine?.execution &&
        machine.execution.harness === "claude-code" && (
          <p>
            Saved selection:{" "}
            {machine.execution.harness === "claude-code"
              ? "Claude Code"
              : "OpenCode"}{" "}
            · {machine.execution.model}
          </p>
        )}
      <label>
        {features ? "Feature" : "Harness"}{" "}
        <select
          value={selected}
          onChange={(e) => setSelected(e.target.value as Consumer)}
        >
          {options.map((value) => (
            <option key={value} value={value}>
              {
                {
                  codex: "Codex",
                  "claude-code": "Claude Code",
                  opencode: "OpenCode",
                  images: "Images",
                  voice: "Voice",
                  github: "GitHub",
                }[value]
              }
            </option>
          ))}
        </select>
      </label>
      <HarnessConnection
        key={selected}
        consumer={selected}
        onOpenUpdates={onOpenUpdates}
      />
    </div>
  );
}
