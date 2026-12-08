import { MachinePairing, pendingMachinePairing } from "./MachinePairing";
import { HostedAuth } from "./HostedAuth";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { App } from "./App";
import { getViteEnv } from "./env";

const convexUrl = getViteEnv("VITE_CONVEX_URL");

const root = createRoot(document.getElementById("root")!);

if (convexUrl && pendingMachinePairing()) {
  root.render(<MachinePairing url={convexUrl} />);
} else if (!convexUrl) {
  root.render(
    <StrictMode>
      <div
        style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          background: "#000000",
          color: "#e2e8f0",
          fontFamily:
            'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          padding: "24px",
        }}
      >
        <div
          style={{
            maxWidth: "640px",
            width: "100%",
            borderRadius: "16px",
            padding: "24px",
            background: "rgba(10, 10, 10, 0.92)",
            border: "1px solid rgba(148, 163, 184, 0.18)",
          }}
        >
          <h1 style={{ margin: 0, fontSize: "20px", fontWeight: 700 }}>
            Shell Configuration Error
          </h1>
          <p style={{ margin: "12px 0 0", lineHeight: 1.6, color: "#cbd5e1" }}>
            <code>VITE_CONVEX_URL</code> is missing. Set it in the repo root{" "}
            <code>.env.local</code> and restart <code>pnpm start</code> (or{" "}
            <code>pnpm dev:shell</code> if you are only running the shell).
          </p>
        </div>
      </div>
    </StrictMode>,
  );
} else {
  const client = new ConvexReactClient(convexUrl);

  root.render(
    <StrictMode>
      {import.meta.env.VITE_RELEASE_SHA && (
        <span title={`Frontend commit: ${import.meta.env.VITE_RELEASE_SHA}`} style={{ position: "fixed", bottom: 4, right: 8, zIndex: 10000, color: "#fff", background: "#27272a", padding: "2px 6px", fontSize: 11 }}>
          Staging · {import.meta.env.VITE_RELEASE_SHA.slice(0, 8)}
        </span>
      )}
      {import.meta.env.VITE_WORKOS_AUTH === "1" ? (
        <HostedAuth client={client}>
          <App />
        </HostedAuth>
      ) : (
        <ConvexProvider client={client}>
          <App />
        </ConvexProvider>
      )}
    </StrictMode>,
  );
}
