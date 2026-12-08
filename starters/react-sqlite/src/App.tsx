import { useEffect, useState } from "react";
import { api } from "./api";
import softboxLogo from "./assets/softbox-logo.png";
export default function App({
  hosted = false,
  onHealthy,
  onError,
}: {
  hosted?: boolean;
  onHealthy?: () => void;
  onError?: () => void;
}) {
  const [showHelp, setShowHelp] = useState(false);
  const [status, setStatus] = useState<"loading" | "connected" | "unavailable">(
    "loading",
  );
  async function refresh() {
    const health = await api<{ connected: boolean }>("health");
    if (!health.connected) throw new Error("Database unavailable");
    await api("notes");
    setStatus("connected");
  }
  useEffect(() => {
    let mounted = true;
    void refresh()
      .then(() => {
        if (mounted) onHealthy?.();
      })
      .catch(() => {
        if (mounted) {
          setStatus("unavailable");
          onError?.();
        }
      });
    return () => {
      mounted = false;
    };
  }, [hosted]);
  return (
    <main className="softbox-welcome">
      <div className="welcome-content">
        <img
          className="welcome-logo"
          src={softboxLogo}
          alt="Softbox"
          width="2170"
          height="725"
        />
        <p className="welcome-version">Version 0.1.0</p>
        <section
          className="storage-status"
          aria-label="Storage status"
          data-status={status}
        >
          <strong role="status">
            <span className="status-dot" aria-hidden="true" />
            {status === "loading"
              ? "Connecting to SQLite…"
              : status === "connected"
                ? "SQLite connected"
                : "SQLite unavailable"}
          </strong>
          {status === "unavailable" && (
            <button
              className="retry-button"
              onClick={() => {
                setStatus("loading");
                void refresh()
                  .then(() => onHealthy?.())
                  .catch(() => {
                    setStatus("unavailable");
                    onError?.();
                  });
              }}
            >
              Retry connection
            </button>
          )}
        </section>
        <button
          className="start-button"
          aria-expanded={showHelp}
          aria-controls="start-help"
          onClick={() => setShowHelp(!showHelp)}
        >
          How to start
        </button>
        <p id="start-help" className="start-help" hidden={!showHelp}>
          Describe what you want to build in the Softbox editor.
        </p>
      </div>
    </main>
  );
}
