import { useEffect, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { PowerSettings } from "./PowerSettings";
import { VpsSetupForm } from "./VpsSetupForm";

export function MachineSettings() {
  const hosted = import.meta.env.VITE_WORKOS_AUTH === "1";
  const connection = useQuery(
    "connections:status" as any,
    hosted ? {} : "skip",
  );
  if (!hosted)
    return <p>Machine pairing is available in your hosted workspace.</p>;
  if (!connection) return <p role="status">Reading workspace…</p>;
  return (
    <Machines
      workspace={Boolean(connection.workspace)}
      daytonaConnected={connection.daytona}
    />
  );
}
function Machines({
  workspace,
  daytonaConnected,
}: {
  workspace: boolean;
  daytonaConnected: boolean;
}) {
  const convex = useConvex();
  const status = useQuery("machines:status" as any, workspace ? {} : "skip");
  const setup = useQuery("daytonaSetup:status" as any, {});
  const vpsSetup = useQuery("vpsSetup:status" as any, {});
  const [provider, setProvider] = useState<"daytona" | "vps">("daytona");
  const [codeHash, setCodeHash] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [address, setAddress] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const active = status?.machines.find(
    (m: any) => m._id === status.activeMachineId && !m.revokedAt,
  );
  const settingUp = setup?.state === "running" || vpsSetup?.state === "running";
  useEffect(() => {
    if (vpsSetup?.state === "running" || vpsSetup?.state === "error")
      setProvider("vps");
  }, [vpsSetup?.state]);
  async function pair() {
    setBusy(true);
    setMessage("");
    try {
      if (!workspace) await convex.mutation("machines:provision" as any, {});
      await convex.mutation("machines:beginPairing" as any, {
        provider,
        codeHash: codeHash.trim(),
        publicKeyFingerprint: fingerprint.trim(),
        ...(provider === "vps"
          ? { endpoint: address.trim() }
          : { providerRef: address.trim() }),
      });
      setMessage(
        "Approved for 10 minutes. Run pair-finish on this machine, then restart its runner. Existing apps keep their original machine binding.",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Pairing failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="connection-settings space-y-5">
      {((provider === "daytona" && !active) ||
        active?.provider === "daytona") &&
        setup && <p role="status">{setup.message}</p>}
      {(provider === "vps" || active?.provider === "vps") && vpsSetup && (
        <p role="status">{vpsSetup.message}</p>
      )}
      {provider === "daytona" && setup?.state === "error" && !settingUp && (
        <button
          disabled={busy || !daytonaConnected}
          onClick={() => void setupDaytona()}
        >
          Retry machine setup
        </button>
      )}
      {active ? (
        <>
          <h3>{active.provider === "vps" ? "Your VPS" : "Daytona"}</h3>
          <p role="status">
            {now - (active.heartbeatAt ?? 0) > 90000
              ? "Offline — start your machine or reconnect the runner."
              : active.connectionStatus}
          </p>
          <p>
            Runner {active.runnerVersion} · Protocol {active.protocolVersion}
          </p>
          <p>{active.endpoint ?? active.providerRef}</p>
          <p>
            {active.resources
              ? `${active.resources.cpu} CPUs · ${active.resources.memoryGiB.toFixed(1)} GiB RAM · ${active.resources.diskGiB.toFixed(1)} GiB disk`
              : "Resources unavailable until the runner reports them."}
          </p>
          <PowerSettings />
          {active.provider === "vps" &&
            vpsSetup &&
            vpsSetup.state !== "ready" &&
            (!vpsSetup.machineId || vpsSetup.machineId === active._id) && (
              <VpsSetupForm setup={vpsSetup} />
            )}
          <p>
            One active machine per workspace. Replacing a machine leaves
            existing apps on their original machine; it does not copy or
            recreate them.
          </p>
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await convex.mutation("machines:revoke" as any, {
                  machineId: active._id,
                });
              } catch {
                setMessage("Could not disconnect the machine.");
              } finally {
                setBusy(false);
              }
            }}
          >
            Disconnect machine
          </button>
        </>
      ) : (
        <>
          <h3>Set up your machine</h3>
          <label>
            Machine provider{" "}
            <select
              value={provider}
              disabled={busy || settingUp}
              onChange={(e) => {
                setProvider(e.target.value as typeof provider);
                setAddress("");
              }}
            >
              <option value="daytona">Daytona</option>
              <option value="vps">Your VPS</option>
            </select>
          </label>
          {provider === "daytona" && (
            <>
              <p>
                Softbox creates a private machine in your Daytona account and
                connects it automatically. Daytona usage is billed to your
                account.
              </p>
              {!daytonaConnected && (
                <p>
                  Save your Daytona API key below, then set up your machine.
                </p>
              )}
              <button
                disabled={busy || !daytonaConnected || settingUp}
                onClick={() => void setupDaytona()}
              >
                {setup?.state === "running"
                  ? "Setting up your machine…"
                  : "Set up my machine"}
              </button>
            </>
          )}
          {provider === "vps" && (
            <VpsSetupForm
              setup={vpsSetup}
              disabled={busy || setup?.state === "running"}
            />
          )}
          <details>
            <summary>
              {provider === "vps"
                ? "Pair an already installed runner manually"
                : "Pair an existing Daytona machine manually"}
            </summary>
            <p>
              Install the portable runner on your machine, then run{" "}
              <code>pair-prepare</code>. Enter the public pairing hash and
              verified fingerprint here.
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void pair();
              }}
              className="space-y-3"
            >
              <p>
                {provider === "vps"
                  ? "Use a running Linux server with Docker and a public HTTPS endpoint. Start powered-off servers through your hosting provider."
                  : "Use a Docker-enabled Daytona sandbox. Connect a separate Daytona infrastructure key below for power and preview access."}
              </p>
              <label>
                {provider === "vps" ? "HTTPS endpoint" : "Sandbox ID"}
                <input
                  required
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder={
                    provider === "vps"
                      ? "https://runner.example.com"
                      : "Sandbox ID"
                  }
                />
              </label>
              <label>
                Pairing hash
                <input
                  required
                  pattern="[a-f0-9]{64}"
                  value={codeHash}
                  onChange={(e) => setCodeHash(e.target.value)}
                />
              </label>
              <label>
                Machine fingerprint
                <input
                  required
                  pattern="[a-f0-9]{64}"
                  value={fingerprint}
                  onChange={(e) => setFingerprint(e.target.value)}
                />
              </label>
              <button disabled={busy || settingUp}>Approve pairing</button>
            </form>
          </details>
        </>
      )}
      <p role="status">{message}</p>
    </section>
  );

  async function setupDaytona() {
    setBusy(true);
    setMessage("");
    try {
      await convex.mutation("daytonaSetup:request" as any, {});
    } catch {
      setMessage(
        "Could not start setup. Check your Daytona connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
}
