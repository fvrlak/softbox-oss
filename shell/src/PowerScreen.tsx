import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { installStarterApps } from "./installStarters";
import { request } from "./hostedRequest";
import { waitForRuntime } from "./waitForRuntime";
import { useConvex, useMutation, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import * as Dialog from "@radix-ui/react-dialog";
import { Power } from "lucide-react";
import { BiosScreen } from "./BiosScreen";
import { ConnectionSettings } from "./ConnectionSettings";
import "./PowerScreen.css";

type PowerLogEntry = {
  label: string;
  state: "running" | "ok" | "error";
  at: number;
  detail?: string;
};

const postLabels: Record<string, string> = {
  "Request accepted": "Power controller",
  "Read workspace connection": "Workspace configuration",
  "Unlock machine credentials": "Machine credentials",
  "Locate hosted machine": "Detecting hosted machine",
  "Stop machine for restart": "Machine reset",
  "Start machine": "Machine power-on",
  "Start machine (up to 90 seconds)": "Machine power-on",
  "Check Softbox runtime": "Runtime check",
  "Launch Softbox services": "Runtime services",
  "Starting Softbox": "Runtime initialization",
};

export function PowerScreen({
  children,
  onReady,
}: {
  children?: ReactNode;
  onReady?: () => void;
}) {
  const convex = useConvex();
  const [checkedAt, setCheckedAt] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setCheckedAt(Date.now()), 20000);
    return () => clearInterval(timer);
  }, []);
  const refreshedState = useQuery(
    makeFunctionReference<
      "query",
      { checkedAt: number },
      {
        status: string;
        provider?: "daytona" | "vps";
        lifecycle?: string[];
        operation: string | null;
        powerLog?: PowerLogEntry[];
        machineSpecs?: {
          cpu: number;
          memoryGiB: number;
          diskGiB: number;
        } | null;
      }
    >("workspaceControl:status"),
    { checkedAt },
  );
  // Changing checkedAt briefly returns undefined while Convex subscribes to
  // the refreshed query. That is a loading gap, not a machine state change.
  const lastState = useRef(refreshedState);
  useEffect(() => {
    if (refreshedState !== undefined) lastState.current = refreshedState;
  }, [refreshedState]);
  const state = refreshedState ?? lastState.current;
  const control = useMutation(
    makeFunctionReference<
      "mutation",
      { action: "start" },
      { accepted: boolean }
    >("workspaceControl:request"),
  );
  const [pending, setPending] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [probe, setProbe] = useState<
    "connecting" | "runtime" | "starters" | "apps" | "ready" | "error"
  >("connecting");
  const [installingStarters, setInstallingStarters] = useState(false);
  const [startupError, setStartupError] = useState("");
  const [failedProbe, setFailedProbe] = useState<
    "runtime" | "starters" | "apps" | null
  >(null);
  const [retry, setRetry] = useState(0);
  const [desktopOpened, setDesktopOpened] = useState(false);
  // A new page visit may wake Daytona once. Shutdown remains local to this
  // open page, and status polling must not turn the machine back on.
  const entryHandled = useRef(false);
  const startInFlight = useRef(false);
  const [foreground, setForeground] = useState(!document.hidden);
  useEffect(() => {
    const update = () => setForeground(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const startMachine = useCallback(async () => {
    if (startInFlight.current || state?.operation) return;
    entryHandled.current = true;
    startInFlight.current = true;
    setPending(true);
    setStarting(true);
    setError("");
    setConnectionsOpen(false);
    setFailedProbe(null);
    setStartupError("");
    try {
      const result = await control({ action: "start" });
      if (!result.accepted)
        setError(
          "Another machine operation is in progress. Try again shortly.",
        );
    } catch (error) {
      setError(
        `Could not start your machine. ${error instanceof Error ? error.message : "Please try again."}`,
      );
    } finally {
      startInFlight.current = false;
      setPending(false);
    }
  }, [control, state?.operation]);
  const canAutoStart =
    state?.provider === "daytona" && state.lifecycle?.includes("start");
  const shouldAutoStart = Boolean(
    foreground &&
    !entryHandled.current &&
    canAutoStart &&
    !state?.operation &&
    (["stopped", "offline", "unknown", "error"].includes(state.status) ||
      (state.status === "ready" &&
        probe === "error" &&
        failedProbe === "runtime")),
  );
  const waitingForShutdown =
    !entryHandled.current && canAutoStart && state?.status === "stopping";
  useEffect(() => {
    if (
      (state?.status === "ready" && probe === "ready") ||
      (state?.operation &&
        ["starting", "restarting", "deploying"].includes(state.status))
    ) {
      entryHandled.current = true;
    } else if (shouldAutoStart) {
      void startMachine();
    }
  }, [state?.status, state?.operation, probe, shouldAutoStart, startMachine]);
  useEffect(() => {
    if (state?.status !== "ready" || pending || error) {
      setProbe("connecting");
      return;
    }
    let active = true;
    const abort = new AbortController();
    setStartupError("");
    setFailedProbe(null);
    let checking: "runtime" | "starters" | "apps" = "runtime";
    setInstallingStarters(false);
    setProbe("runtime");
    void waitForRuntime(abort.signal)
      .then(async () => {
        if (!active) return;
        const starters = await convex.query("starters:status" as any, {});
        if (!active) return;
        if (!starters.complete) {
          checking = "starters";
          setInstallingStarters(true);
          setProbe("starters");
          await installStarterApps(abort.signal);
        }
        checking = "apps";
        if (active) setProbe("apps");
        return convex.query("apps:listApps" as any, {});
      })
      .then(() => {
        if (active) setProbe("ready");
      })
      .catch((error) => {
        if (active) {
          setFailedProbe(checking);
          setStartupError(
            error instanceof Error ? error.message : "Startup failed",
          );
          setProbe("error");
        }
      });
    return () => {
      active = false;
      abort.abort();
    };
  }, [state?.status, convex, retry, pending, error]);
  useEffect(() => {
    if (
      starting &&
      !pending &&
      (error ||
        state?.status === "error" ||
        state?.status === "stopping" ||
        (state?.status === "ready" && ["ready", "error"].includes(probe)))
    ) {
      setStarting(false);
    }
  }, [starting, pending, error, state?.status, probe]);
  const waitingForRuntime = Boolean(
    starting &&
    !pending &&
    !state?.operation &&
    state &&
    ["offline", "stopped", "unknown"].includes(state.status),
  );
  useEffect(() => {
    if (!waitingForRuntime) return;
    const timer = setTimeout(
      () =>
        setError("The machine has not connected to Softbox. Retry startup."),
      90000,
    );
    return () => clearTimeout(timer);
  }, [waitingForRuntime]);
  const status =
    pending ||
    shouldAutoStart ||
    waitingForShutdown ||
    (waitingForRuntime && !error)
      ? "starting"
      : error
        ? "error"
        : state?.status === "ready"
          ? probe === "ready"
            ? "ready"
            : probe === "error"
              ? "error"
              : "starting"
          : state?.status;
  const stopped = status === "stopped";
  const unknown = status === "unknown";
  const deploying = status === "deploying";
  const boot = !stopped && status !== "stopping" && status !== "ready";
  const waking = pending || shouldAutoStart;
  const powerLog: PowerLogEntry[] =
    deploying || waking || waitingForShutdown || waitingForRuntime || error
      ? []
      : [...(state?.powerLog ?? [])];
  if (waking) {
    powerLog.push({ label: "Start machine", state: "running", at: 0 });
  } else if (error) {
    powerLog.push({ label: "Start machine", state: "error", at: 0 });
  } else if (waitingForRuntime) {
    powerLog.push({ label: "Connecting to machine", state: "running", at: 0 });
  } else if (state?.status === "ready") {
    powerLog.push({
      label: "Checking runtime",
      state:
        failedProbe === "runtime"
          ? "error"
          : ["connecting", "runtime"].includes(probe)
            ? "running"
            : "ok",
      at: 1,
      ...(failedProbe === "runtime"
        ? {
            detail: `Could not reach the runtime or load your apps. ${startupError || "Check the machine connection and retry."}`,
          }
        : {}),
    });
    if (installingStarters)
      powerLog.push({
        label: "Installing starter apps",
        state:
          probe === "starters"
            ? "running"
            : failedProbe === "starters"
              ? "error"
              : "ok",
        at: 2,
        ...(failedProbe === "starters" ? { detail: startupError } : {}),
      });
    if (probe === "apps" || probe === "ready" || failedProbe === "apps")
      powerLog.push({
        label: "Loading apps",
        state:
          failedProbe === "apps"
            ? "error"
            : probe === "ready"
              ? "ok"
              : "running",
        at: 3,
        ...(failedProbe === "apps" ? { detail: startupError } : {}),
      });
  }
  const visible = stopped || status === "stopping" || boot;
  const canRepairConnection =
    state?.provider === "daytona" &&
    (status === "error" || status === "offline" || unknown);
  const rejectedDaytonaKey = canRepairConnection && powerLog.some(
    (entry) =>
      entry.label === "Locate hosted machine" &&
      entry.state === "error" &&
      /invalid credentials|unauthorized|\b401\b/i.test(entry.detail ?? ""),
  );
  const specs = state?.machineSpecs;
  const missingSpecs = status === "error" ? "Unavailable" : "Detecting...";
  const previousStatus = useRef(status);
  useEffect(() => {
    if (status === "ready") setDesktopOpened(true);
    if (
      status === "ready" &&
      ["starting", "restarting"].includes(previousStatus.current ?? "")
    )
      onReady?.();
    previousStatus.current = status;
  }, [status, onReady]);

  async function turnOn() {
    if (pending || state?.operation) return;
    if (state?.status === "ready" && !error) {
      setRetry((value) => value + 1);
      return;
    }
    await startMachine();
  }

  return (
    <>
      {(status === "ready" || desktopOpened) && children}
      <Dialog.Root open={visible}>
        <Dialog.Portal>
          <Dialog.Content
            aria-describedby={undefined}
            onEscapeKeyDown={(event) => event.preventDefault()}
            onPointerDownOutside={(event) => event.preventDefault()}
            className={`fixed inset-0 z-[20000] h-dvh overflow-y-auto bg-black outline-none ${boot ? "power-bios" : "grid place-items-center p-6 text-center text-[#ed8058]"}`}
            style={{
              fontFamily: boot ? undefined : "Arial, Helvetica, sans-serif",
            }}
          >
            <Dialog.Title className="sr-only">Machine power</Dialog.Title>
            {boot ? (
              <BiosScreen
                restart={status === "restarting"}
                footer={
                  <>
                    {error && (
                      <p role="alert" className="power-bios__error">
                        {error}
                      </p>
                    )}
                    {rejectedDaytonaKey && (
                      <p role="alert" className="power-bios__detail">
                        Daytona rejected your saved API key. Open machine
                        connections and replace it with a valid key from the
                        organization that owns your machine, then retry startup.
                      </p>
                    )}
                    {status === "error" || status === "offline" || unknown ? (
                      <div className="power-bios__actions">
                        {(state?.status === "ready" ||
                          (state?.provider !== "vps" &&
                            (!state?.lifecycle ||
                              state.lifecycle.includes("start")))) && (
                          <button
                            className="underline underline-offset-4 disabled:opacity-40"
                            disabled={pending || Boolean(state?.operation)}
                            onClick={() => void turnOn()}
                          >
                            {pending
                              ? "CONNECTING..."
                              : unknown
                                ? "Turn on"
                                : "Retry startup"}
                          </button>
                        )}
                        {state?.provider === "vps" && (
                          <p role="status">
                            Start or reconnect your server and runner. Softbox
                            will reconnect automatically.
                          </p>
                        )}
                        {canRepairConnection && (
                          <button
                            className="underline underline-offset-4"
                            aria-expanded={connectionsOpen}
                            aria-controls="startup-machine-connections"
                            onClick={() => setConnectionsOpen((open) => !open)}
                          >
                            {connectionsOpen ? "Close machine connections" : "Machine connections"}
                          </button>
                        )}
                      </div>
                    ) : null}
                    {canRepairConnection && connectionsOpen && (
                      <div id="startup-machine-connections" className="power-bios__connections">
                        <ConnectionSettings section="machines" />
                        <p>After saving your key, select Retry startup.</p>
                      </div>
                    )}
                  </>
                }
              >
                <div className="power-bios__identification">
                  <p>SOFTBOX Virtual Workstation</p>
                  <p>
                    {deploying
                      ? "System update"
                      : status === "restarting"
                        ? "Warm restart"
                        : "System boot"}
                  </p>
                </div>
                <dl
                  className="power-bios__specs"
                  aria-label="Machine specifications"
                >
                  {[
                    [
                      "Processor allocation",
                      specs ? `${specs.cpu} vCPU` : missingSpecs,
                    ],
                    [
                      "System memory",
                      specs ? `${specs.memoryGiB * 1024} MiB` : missingSpecs,
                    ],
                    [
                      "Virtual disk",
                      specs ? `${specs.diskGiB} GiB` : missingSpecs,
                    ],
                    ["Boot state", status?.toUpperCase() ?? "UNKNOWN"],
                  ].map(([label, value]) => (
                    <div className="power-bios__row" key={label}>
                      <dt>{label}</dt>
                      <dd>
                        <span aria-hidden="true">: </span>
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
                <div
                  className="power-bios__post"
                  role="log"
                  aria-label="Machine startup progress"
                  aria-live="polite"
                >
                  <p>Workspace Plug and Play Extension</p>
                  <p>
                    {deploying
                      ? "Installing system update..."
                      : waking
                        ? "Waking your machine..."
                        : waitingForShutdown
                          ? "Waiting for machine shutdown..."
                          : waitingForRuntime && !error
                            ? "Waiting for machine connection..."
                            : unknown
                              ? "Machine state unavailable."
                              : "Connecting to machine..."}
                  </p>
                  {powerLog.map((entry, index) => (
                    <div
                      className="power-bios__entry"
                      key={`${entry.at}:${index}`}
                    >
                      <p className="power-bios__row">
                        <span>{postLabels[entry.label] ?? entry.label}</span>
                        <span aria-hidden="true">:</span>
                        <span
                          className={
                            entry.state === "error" ? "power-bios__error" : ""
                          }
                        >
                          [
                          {entry.state === "running"
                            ? "...."
                            : entry.state === "ok"
                              ? " OK "
                              : "FAIL"}
                          ]
                        </span>
                      </p>
                      {entry.detail && (
                        <p className="power-bios__detail power-bios__error">
                          {entry.detail}
                        </p>
                      )}
                    </div>
                  ))}
                  {!unknown && !deploying && !powerLog.length && (
                    <p>
                      {status === "error"
                        ? "POST diagnostics unavailable."
                        : "Detecting system devices..."}
                    </p>
                  )}
                  {status === "error" && (
                    <p
                      role="alert"
                      className="power-bios__halt power-bios__error"
                    >
                      SYSTEM HALTED
                    </p>
                  )}
                  {status !== "error" && (
                    <span className="power-bios__cursor" aria-hidden="true">
                      _
                    </span>
                  )}
                </div>
              </BiosScreen>
            ) : (
              <p role="status" className="power-screen__shutdown-message">
                {stopped ? (
                  <>
                    It’s now safe to close
                    <br />
                    your browser.
                  </>
                ) : (
                  <>
                    Please wait while your machine
                    <br />
                    shuts down.
                  </>
                )}
              </p>
            )}
            {stopped &&
              (!state?.lifecycle || state.lifecycle.includes("start")) && (
                <div className="absolute bottom-6 right-6 left-6 flex flex-col items-end gap-3 sm:bottom-8 sm:right-8">
                  {error && (
                    <p role="alert" className="max-w-sm text-right text-sm">
                      {error}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={pending || Boolean(state?.operation)}
                    onClick={() => void turnOn()}
                    className="inline-flex items-center gap-2 rounded-sm px-2 py-2 text-[13px] font-bold opacity-75 hover:opacity-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:opacity-100 disabled:cursor-wait disabled:opacity-40"
                  >
                    <Power aria-hidden="true" className="size-3.5" />
                    {pending ? "Turning on…" : "Turn on again"}
                  </button>
                </div>
              )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
