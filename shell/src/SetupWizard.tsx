import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type FormEvent,
} from "react";
import { useConvex, useQuery } from "convex/react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@shell/components/ui/dialog";
import { HarnessConnection } from "./HarnessConnection";
import { VpsSetupForm } from "./VpsSetupForm";
import { request } from "./hostedRequest";
import { MACHINE_OFFLINE_AFTER_MS } from "../../worker/src/shared/machineProtocol";
import "./SetupWizard.css";

const harnesses = {
  codex: "Codex",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
} as const;
export function SetupWizard({
  open,
  onOpenChange,
  connection,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: { daytona: boolean; workspace: { workspaceId: string } | null };
}) {
  const convex = useConvex();
  const machine = useQuery(
    "credentialSetup:status" as any,
    open && connection.workspace ? {} : "skip",
  );
  const daytona = useQuery("daytonaSetup:status" as any, open ? {} : "skip");
  const vps = useQuery("vpsSetup:status" as any, open ? {} : "skip");
  const [step, setStep] = useState<1 | 2>(1);
  const [provider, setProvider] = useState<"daytona" | "vps">("daytona");
  const [harness, setHarness] = useState<keyof typeof harnesses>("codex");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [harnessBusy, setHarnessBusy] = useState(false);
  const [vpsBusy, setVpsBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(Date.now);
  const id = useId();
  const machineForm = `${id}-machine-form`;
  const harnessForm = `${id}-harness-form`;
  const advancedMachine = useRef<string | null>(null);
  const running = daytona?.state === "running" || vps?.state === "running";
  const ready = Boolean(
    machine?.ready &&
    machine.heartbeatAt &&
    now - machine.heartbeatAt < MACHINE_OFFLINE_AFTER_MS &&
    !running,
  );
  const pairedOffline = Boolean(machine?.publicKey && !ready && !running);
  const progress = provider === "vps" ? vps : daytona;
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [open]);
  const selectedConnection = Boolean(
    machine?.execution?.harness === harness &&
    machine.connections?.some(
      (c: any) =>
        c.harness === harness &&
        c.ready &&
        c.connectionRevision === machine.execution.connectionRevision &&
        c.model === machine.execution.model,
    ),
  );
  const reportedConnection = machine?.connections?.find(
    (c: any) => c.harness === harness && c.ready,
  );
  useEffect(() => {
    if (vps?.state === "running" || vps?.state === "error") setProvider("vps");
  }, [vps?.state]);
  useEffect(() => {
    if (machine?.provider) setProvider(machine.provider);
  }, [machine?.provider]);
  useEffect(() => {
    if (ready) setStarting(false);
  }, [ready]);
  useEffect(() => {
    if (!starting) return;
    const timer = setTimeout(() => {
      setStarting(false);
      setMessage(
        "The machine has not reconnected. Check its connection and retry.",
      );
    }, 90000);
    return () => clearTimeout(timer);
  }, [starting]);
  useEffect(() => {
    if (!ready) {
      setStep(1);
      return;
    }
    if (advancedMachine.current !== machine.machineId) {
      advancedMachine.current = machine.machineId;
      const savedHarness =
        machine.execution?.harness ??
        machine.connections?.find((c: any) => c.ready)?.harness;
      if (savedHarness && savedHarness in harnesses) setHarness(savedHarness);
      setStep(2);
    }
  }, [ready, machine?.machineId]);
  useEffect(() => {
    if (!open) setApiKey("");
  }, [open]);

  async function setupDaytona(event: FormEvent) {
    event.preventDefault();
    if (busy || running || starting) return;
    const secret = apiKey.trim();
    setApiKey("");
    setBusy(true);
    setMessage("");
    try {
      if (secret)
        await request("/api/connections", "POST", {
          provider: "daytona",
          key: secret,
        });
      else if (!connection.daytona)
        throw new Error("Enter your Daytona API key.");
      if (pairedOffline) {
        const result = await convex.mutation(
          "workspaceControl:request" as any,
          { action: "start" },
        );
        if (!result.accepted)
          throw new Error(
            "Another machine operation is in progress. Retry shortly.",
          );
        setStarting(true);
      } else await convex.mutation("daytonaSetup:request" as any, {});
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not start machine setup.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function finish(skipHarness: boolean, useReportedConnection = false) {
    if (!ready || busy) return;
    setBusy(true);
    setMessage("");
    try {
      if (useReportedConnection && !selectedConnection && reportedConnection) {
        await convex.mutation("machines:selectExecution" as any, {
          machineId: machine.machineId,
          execution: {
            harness,
            model: reportedConnection.model,
            connectionRevision: reportedConnection.connectionRevision,
          },
        });
      }
      await convex.mutation("onboarding:complete" as any, { skipHarness });
      onOpenChange(false);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not finish setup. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  function tabKeys(event: KeyboardEvent) {
    if (!ready || busy || harnessBusy) return;
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const next =
        event.key === "Home" ? 1 : event.key === "End" ? 2 : step === 1 ? 2 : 1;
      setStep(next);
      document.getElementById(`${id}-tab-${next}`)?.focus();
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy && !harnessBusy) onOpenChange(value);
      }}
    >
      <DialogContent className="setup-wizard flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-[680px]">
        <DialogHeader>
          <DialogTitle>Set up Softbox</DialogTitle>
          <DialogDescription className="sr-only">
            Connect a required machine, then optionally add an AI harness.
          </DialogDescription>
        </DialogHeader>
        <div
          className="setup-wizard__tabs"
          role="tablist"
          aria-label="Setup steps"
          onKeyDown={tabKeys}
        >
          {([1, 2] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              id={`${id}-tab-${value}`}
              aria-controls={`${id}-panel-${value}`}
              aria-selected={step === value}
              tabIndex={step === value ? 0 : -1}
              disabled={busy || harnessBusy || (value === 2 && !ready)}
              onClick={() => setStep(value)}
            >
              {value === 1 ? "1. Machine" : "2. AI harness"}
              <span>
                {value === 1 ? (ready ? "Connected" : "Required") : "Optional"}
              </span>
            </button>
          ))}
        </div>
        <div
          className="setup-wizard__body connection-settings"
          role="tabpanel"
          id={`${id}-panel-${step}`}
          aria-labelledby={`${id}-tab-${step}`}
        >
          {step === 1 ? (
            <>
              <h3>Connect a machine</h3>
              <p>Runs your apps and stores your files.</p>
              {ready ? (
                <p role="status">Your machine is connected and ready.</p>
              ) : (
                <>
                  <div
                    className="setup-wizard__choices"
                    role="group"
                    aria-label="Machine provider"
                  >
                    {(["daytona", "vps"] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={provider === value}
                        disabled={
                          busy ||
                          running ||
                          vpsBusy ||
                          Boolean(machine?.publicKey)
                        }
                        onClick={() => {
                          setProvider(value);
                          setApiKey("");
                          setMessage("");
                        }}
                      >
                        {value === "daytona" ? "Daytona" : "VPS"}
                      </button>
                    ))}
                  </div>
                  {provider === "daytona" ? (
                    <form id={machineForm} onSubmit={setupDaytona}>
                      <div className="setup-wizard__field-heading">
                        <label htmlFor={`${id}-daytona-key`}>
                          Daytona API key
                        </label>
                        <a
                          href="https://app.daytona.io/dashboard/keys"
                          target="_blank"
                          rel="noreferrer"
                        >
                          Get API key
                        </a>
                      </div>
                      <input
                        id={`${id}-daytona-key`}
                        type="password"
                        autoComplete="off"
                        placeholder={
                          connection.daytona
                            ? "Saved key connected"
                            : "Paste API key"
                        }
                        value={apiKey}
                        required={!connection.daytona}
                        disabled={busy || running || starting}
                        onChange={(e) => setApiKey(e.target.value)}
                      />
                      <p>
                        {pairedOffline
                          ? "Starts your existing Daytona machine."
                          : "Creates a private machine in your Daytona account."}{" "}
                        Usage is billed by Daytona.
                      </p>
                    </form>
                  ) : pairedOffline ? (
                    <p role="status">
                      Start or reconnect your VPS to continue. Softbox will
                      reconnect automatically.
                    </p>
                  ) : (
                    <>
                      <details>
                        <summary>Server requirements</summary>
                        <p>
                          Ubuntu or Debian x86-64, administrator access, at
                          least 25 GiB disk space, and ports 80 and 443
                          reachable.
                        </p>
                      </details>
                      <VpsSetupForm
                        setup={vps}
                        compact
                        formId={machineForm}
                        disabled={busy || running}
                        onBusyChange={setVpsBusy}
                      />
                    </>
                  )}
                  {progress?.message &&
                    (running || progress.state === "error") && (
                      <p role={progress.state === "error" ? "alert" : "status"}>
                        {progress.message}
                      </p>
                    )}
                  {pairedOffline && provider === "daytona" && (
                    <p role="status">
                      {starting
                        ? "Starting your machine…"
                        : "Your machine is offline. Start it to continue."}
                    </p>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <h3>Connect an AI harness</h3>
              <p>
                Use Tasks and Mini CRM now. Connect a harness to create apps or
                change their code. You can set this up later in Settings.
              </p>
              <div
                className="setup-wizard__choices"
                role="group"
                aria-label="AI harness"
              >
                {Object.entries(harnesses).map(([value, label]) => (
                  <button
                    type="button"
                    key={value}
                    aria-pressed={harness === value}
                    disabled={harnessBusy || busy}
                    onClick={() => {
                      setHarness(value as keyof typeof harnesses);
                      setMessage("");
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <HarnessConnection
                key={harness}
                consumer={harness}
                onboarding
                formId={harnessForm}
                onBusyChange={setHarnessBusy}
                onConnected={() => finish(false)}
              />
            </>
          )}
        </div>
        {message && (
          <p role="alert" className="setup-wizard__error">
            {message}
          </p>
        )}
        <footer className="setup-wizard__footer">
          {step === 1 ? (
            <>
              <span>Machine setup is required.</span>
              {ready ? (
                <button
                  type="button"
                  className="setup-wizard__primary"
                  onClick={() => setStep(2)}
                >
                  Next
                </button>
              ) : (
                <button
                  type="submit"
                  form={machineForm}
                  className="setup-wizard__primary"
                  disabled={
                    busy ||
                    running ||
                    vpsBusy ||
                    starting ||
                    (pairedOffline && provider === "vps")
                  }
                >
                  {starting
                    ? "Starting machine…"
                    : pairedOffline && provider === "daytona"
                      ? "Start machine"
                      : running
                        ? "Setting up machine…"
                        : busy || vpsBusy
                          ? "Connecting…"
                          : "Set up & continue"}
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy || harnessBusy}
                onClick={() => setStep(1)}
              >
                Back
              </button>
              <div>
                <button
                  type="button"
                  disabled={busy || harnessBusy || !ready}
                  onClick={() => void finish(true)}
                >
                  Set up later
                </button>
                {selectedConnection || reportedConnection ? (
                  <button
                    type="button"
                    className="setup-wizard__primary"
                    disabled={busy || harnessBusy || !ready}
                    onClick={() => void finish(false, true)}
                  >
                    Finish
                  </button>
                ) : (
                  <button
                    type="submit"
                    form={harnessForm}
                    className="setup-wizard__primary"
                    disabled={busy || harnessBusy || !ready}
                  >
                    {busy || harnessBusy ? "Connecting…" : "Connect & finish"}
                  </button>
                )}
              </div>
            </>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
