import { request } from "./hostedRequest";
import { useEffect, useRef, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { generateKeyPair, exportJWK, compactDecrypt } from "jose";
import {
  keyFingerprint,
  sealCredential,
} from "../../worker/src/shared/credentialEnvelope";

export type Consumer =
  | "codex"
  | "claude-code"
  | "opencode"
  | "images"
  | "voice"
  | "github";
const labels: Record<Consumer, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
  images: "Images (OpenAI)",
  voice: "Voice (TypeSafe)",
  github: "GitHub integration",
};
type ModelSelection = {
  machineId: string;
  model: string;
  connectionRevision: number;
};
export function HarnessConnection({
  consumer = "codex",
  onOpenUpdates,
  onboarding = false,
  formId,
  onBusyChange,
  onConnected,
}: {
  consumer?: Consumer;
  onOpenUpdates?: () => void;
  onboarding?: boolean;
  formId?: string;
  onBusyChange?: (busy: boolean) => void;
  onConnected?: () => Promise<void>;
}) {
  const label = labels[consumer];
  const nativeTerminal = consumer === "codex" || consumer === "opencode";
  const feature = ["images", "voice", "github"].includes(consumer);
  const convex = useConvex();
  const machine = useQuery("credentialSetup:status" as any, {});
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const offline = !machine?.heartbeatAt || now - machine.heartbeatAt > 90000;
  const verifiedFingerprint = machine?.fingerprint;
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const connectingOnboarding = useRef(false);
  const [message, setMessage] = useState("");
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [nativeRevision, setNativeRevision] = useState<number | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const nativeSelectionAttempt = useRef<string | null>(null);
  const reported = (machine?.connections ?? []).filter(
    (c: any) => c.harness === consumer,
  );
  const reportedRevision = Math.max(
    -1,
    ...reported.map((c: any) => c.connectionRevision),
  );
  const connected =
    authenticated !== null &&
    (nativeRevision === null || reportedRevision < nativeRevision)
      ? authenticated
      : reported.some((c: any) => c.ready);
  const [login, setLogin] = useState<{
    verificationUrl: string;
    userCode: string;
  } | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [revision, setRevision] = useState<number | null>(null);
  const [selected, setSelected] = useState("");
  const [draftSelection, setDraftSelection] = useState<ModelSelection | null>(
    null,
  );
  const [pendingSelection, setPendingSelection] =
    useState<ModelSelection | null>(null);
  useEffect(() => {
    onBusyChange?.(busy || pendingSelection !== null);
  }, [busy, pendingSelection, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const modelChoices = [
    ...new Set([
      ...models,
      ...(draftSelection ? [draftSelection.model] : []),
      ...(pendingSelection ? [pendingSelection.model] : []),
    ]),
  ];
  const savingSelection = useRef<typeof pendingSelection>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const available = (machine?.connections ?? []).filter(
      (c: any) => c.harness === consumer && c.ready,
    );
    setModels(available.map((c: any) => c.model));
    setRevision(available[0]?.connectionRevision ?? null);
  }, [consumer, machine?.connections]);
  useEffect(() => {
    if (!nativeTerminal || offline || busy || pendingSelection || !connected)
      return;
    const connection = (machine?.connections ?? [])
      .filter(
        (c: any) =>
          c.harness === consumer &&
          c.ready &&
          (nativeRevision === null || c.connectionRevision >= nativeRevision),
      )
      .sort((a: any, b: any) => b.connectionRevision - a.connectionRevision)[0];
    if (!connection) return;
    const saved = machine.execution;
    if (
      saved?.harness === consumer &&
      saved.connectionRevision === connection.connectionRevision
    )
      return;
    const attempt = `${machine.machineId}:${connection.connectionRevision}`;
    if (nativeSelectionAttempt.current === attempt) return;
    nativeSelectionAttempt.current = attempt;
    setBusy(true);
    setMessage(`Connecting ${label}…`);
    // The protocol still carries a catalog model for older runners. Native
    // The harness chooses its actual model in the CLI, independently of this value.
    setPendingSelection({
      machineId: machine.machineId,
      model: connection.model,
      connectionRevision: connection.connectionRevision,
    });
  }, [
    nativeTerminal,
    consumer,
    label,
    offline,
    busy,
    connected,
    nativeRevision,
    machine,
    pendingSelection,
  ]);
  useEffect(() => {
    if (pendingSelection || draftSelection) return;
    setSelected(
      machine?.execution?.harness === consumer ? machine.execution.model : "",
    );
  }, [
    consumer,
    machine?.machineId,
    machine?.execution?.harness,
    machine?.execution?.model,
  ]);
  useEffect(() => {
    if (!pendingSelection) return;
    const timer = setTimeout(() => {
      if (savingSelection.current === pendingSelection) return;
      setPendingSelection(null);
      setBusy(false);
      setSelected("");
      setDraftSelection(null);
      if (onboarding) {
        connectingOnboarding.current = false;
        setAuthenticated(false);
        setReconnecting(true);
      }
      setMessage(
        nativeTerminal
          ? `${label} has not connected yet. Reconnect and try again.`
          : "Your machine has not reported this connection yet. Check the connection, then select a model.",
      );
    }, 60000);
    return () => clearTimeout(timer);
  }, [pendingSelection, nativeTerminal, onboarding]);
  useEffect(() => {
    if (!pendingSelection || savingSelection.current === pendingSelection)
      return;
    if (machine?.machineId !== pendingSelection.machineId) {
      setPendingSelection(null);
      setBusy(false);
      setSelected("");
      setDraftSelection(null);
      setMessage(
        nativeTerminal
          ? `The active machine changed. Reconnect ${label} on this machine.`
          : "The active machine changed. Select a model on this machine.",
      );
      return;
    }
    const reported = (machine.connections ?? []).filter(
      (connection: any) => connection.harness === consumer,
    );
    if (
      reported.some(
        (connection: any) =>
          connection.connectionRevision > pendingSelection.connectionRevision,
      )
    ) {
      setPendingSelection(null);
      setBusy(false);
      setSelected("");
      setDraftSelection(null);
      setMessage(
        nativeTerminal
          ? `The ${label} connection changed. Reconnect and try again.`
          : "The connection changed. Select a model from the new connection.",
      );
      return;
    }
    if (
      !reported.some(
        (connection: any) =>
          connection.ready &&
          connection.model === pendingSelection.model &&
          connection.connectionRevision === pendingSelection.connectionRevision,
      )
    )
      return;
    savingSelection.current = pendingSelection;
    setMessage(nativeTerminal ? `Connecting ${label}…` : "Saving model…");
    void convex
      .mutation("machines:selectExecution" as any, {
        machineId: pendingSelection.machineId,
        execution: {
          harness: consumer,
          model: pendingSelection.model,
          connectionRevision: pendingSelection.connectionRevision,
        },
      })
      .then(async () => {
        if (mounted.current) {
          setDraftSelection(null);
          setMessage(nativeTerminal ? "" : "Selection saved.");
          if (nativeTerminal) setReconnecting(false);
          if (onboarding && connectingOnboarding.current) {
            connectingOnboarding.current = false;
            await onConnected?.();
          }
        }
      })
      .catch(() => {
        if (mounted.current) {
          if (onboarding) {
            connectingOnboarding.current = false;
            setReconnecting(true);
          }
          setSelected("");
          setDraftSelection(null);
          setMessage(
            nativeTerminal
              ? `Could not activate ${label}. Reconnect and try again.`
              : "Could not save this model. Check the connection and select it again.",
          );
        }
      })
      .finally(() => {
        if (mounted.current) {
          setPendingSelection(null);
          setBusy(false);
        }
      });
  }, [
    consumer,
    convex,
    machine?.machineId,
    machine?.connections,
    pendingSelection,
    nativeTerminal,
    onboarding,
    onConnected,
  ]);
  async function action(
    action: "api-key" | "device-login" | "disconnect" | "status",
  ) {
    if (busy || offline) return;
    if (action === "device-login" && (consumer !== "codex" || machine.allowAccountLogin !== true)) return;
    setBusy(true);
    if (onboarding && (action === "api-key" || action === "device-login"))
      connectingOnboarding.current = true;
    setMessage("");
    setLogin(null);
    const secret = apiKey;
    setApiKey("");
    try {
      const key = JSON.parse(machine.publicKey);
      if ((await keyFingerprint(key)) !== verifiedFingerprint)
        throw new Error(
          "The machine identity does not match its pairing. Reconnect your machine in Settings → Machines.",
        );
      const nonce = [...crypto.getRandomValues(new Uint8Array(32))]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      const grant = await convex.mutation("credentialSetup:begin" as any, {
        action,
        fingerprint: verifiedFingerprint,
        nonce,
      });
      const replyKeys = await generateKeyPair("RSA-OAEP-256", {
        modulusLength: 3072,
        extractable: true,
      });
      const replyKey = await exportJWK(replyKeys.publicKey);
      const envelope = await sealCredential(key, {
        ...grant,
        consumer,
        action,
        ...(action === "api-key" ? { apiKey: secret } : {}),
        replyKey: { kty: replyKey.kty, n: replyKey.n, e: replyKey.e },
      });
      await convex.mutation("credentialSetup:submit" as any, {
        grantId: grant.grantId,
        envelope,
      });
      while (mounted.current && Date.now() < grant.expiresAt) {
        const result = await convex.query("credentialSetup:result" as any, {
          grantId: grant.grantId,
        });
        if (result.failed)
          throw new Error("Your machine rejected the setup request.");
        if (result.response) {
          const decrypted = await compactDecrypt(
            result.response,
            replyKeys.privateKey,
            {
              keyManagementAlgorithms: ["RSA-OAEP-256"],
              contentEncryptionAlgorithms: ["A256GCM"],
            },
          );
          const payload = JSON.parse(
            new TextDecoder().decode(decrypted.plaintext),
          );
          if (payload.grantId !== grant.grantId)
            throw new Error("Invalid machine response.");
          if (payload.error) throw new Error(payload.error);
          if (payload.login) {
            if (
              new URL(payload.login.verificationUrl).origin !==
              "https://auth.openai.com"
            )
              throw new Error("Invalid sign-in URL.");
            setLogin(payload.login);
          }
          if (result.state === "finished") {
            if (
              onboarding &&
              payload.status?.authenticated &&
              (!payload.status?.models?.length ||
                !Number.isInteger(payload.status.revision))
            )
              throw new Error(
                "No usable models were reported for this key. Check your account access or set up the harness later.",
              );
            setLogin(null);
            setAuthenticated(Boolean(payload.status?.authenticated));
            if (nativeTerminal) {
              setNativeRevision(payload.status?.revision ?? null);
              nativeSelectionAttempt.current = null;
              if (!payload.status?.authenticated) setReconnecting(false);
            }
            setModels(payload.status?.models ?? []);
            setRevision(payload.status?.revision ?? null);
            if (
              onboarding &&
              payload.status?.authenticated &&
              payload.status?.models?.length &&
              payload.status?.revision !== undefined
            ) {
              if (nativeTerminal)
                nativeSelectionAttempt.current = `${machine.machineId}:${payload.status.revision}`;
              setSelected(payload.status.models[0]);
              setPendingSelection({
                machineId: machine.machineId,
                model: payload.status.models[0],
                connectionRevision: payload.status.revision,
              });
            }
            setMessage(
              payload.status?.authenticated
                ? consumer === "opencode"
                  ? "OpenCode key saved. Account access and credits are checked when you run an edit."
                  : nativeTerminal
                    ? ""
                    : `${label} connected on your machine.`
                : `${label} disconnected.`,
            );
            return;
          }
        }
        setMessage("Waiting for your machine…");
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      throw new Error("Setup expired. Check your machine and try again.");
    } catch (e) {
      connectingOnboarding.current = false;
      if (mounted.current)
        setMessage(e instanceof Error ? e.message : "Connection failed.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  if (!machine?.publicKey)
    return <p>Connect your machine in Settings → Machines first.</p>;
  const apiKeyForm = (
    <form
      id={formId}
      onSubmit={(e) => {
        e.preventDefault();
        void action("api-key");
      }}
    >
      <label>
        {consumer === "codex" || consumer === "images"
          ? "OpenAI"
          : consumer === "claude-code"
            ? "Anthropic"
            : consumer === "opencode"
              ? "OpenCode"
              : label}{" "}
        API key
        <input
          type="password"
          placeholder="Paste API key"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          required
        />
      </label>
      {!onboarding && (
        <button disabled={busy || offline}>Connect API key</button>
      )}
    </form>
  );
  return (
    <section>
      {!onboarding && (
        <h3>{nativeTerminal ? label : `${label} on your machine`}</h3>
      )}
      {offline && (
        <p role="alert">
          Machine offline. Start or reconnect it to manage or use this
          connection.
        </p>
      )}
      {nativeTerminal && (
        <>
          {connected && <p role="status">{label} connected</p>}
          {!onboarding && (
            <p>Choose models and permissions in the {label} terminal.</p>
          )}
          {connected && !reconnecting && !onboarding && (
            <p>
              <button
                disabled={busy || offline}
                onClick={() => setReconnecting(true)}
              >
                Reconnect
              </button>
              <button
                disabled={busy || offline}
                onClick={() => void action("disconnect")}
              >
                Disconnect
              </button>
            </p>
          )}
          {(!connected || reconnecting) && (
            <>
              {consumer === "codex" && machine.allowAccountLogin === true && (
                <button
                  disabled={busy || offline}
                  onClick={() => void action("device-login")}
                >
                  Sign in with ChatGPT
                </button>
              )}
              {consumer === "codex" && machine.allowAccountLogin === true && !onboarding ? (
                <details>
                  <summary>Use an API key</summary>
                  {apiKeyForm}
                </details>
              ) : (
                apiKeyForm
              )}
            </>
          )}
        </>
      )}
      {!nativeTerminal && !onboarding && (
        <p>
          <button
            disabled={busy || offline}
            onClick={() => void action("disconnect")}
          >
            Disconnect {label}
          </button>
        </p>
      )}
      {consumer === "opencode" && !onboarding && (
        <p>
          Use your OpenCode Zen API key to choose from OpenCode's models.{" "}
          <a href="https://opencode.ai/auth" target="_blank" rel="noreferrer">
            Get an OpenCode API key
          </a>
        </p>
      )}
      {feature && (
        <p>
          The key is stored locally. Account access is checked when you use this
          feature.
        </p>
      )}
      {!nativeTerminal && apiKeyForm}
      {login && (
        <p>
          <a href={login.verificationUrl} target="_blank" rel="noreferrer">
            Authorize at OpenAI
          </a>{" "}
          — code: <strong>{login.userCode}</strong>
        </p>
      )}
      {consumer === "images" && (
        <p>
          Used for the icon description when you create an app. Generated icons
          are saved in that app’s source.
        </p>
      )}
      {consumer === "voice" && (
        <p>
          Used by voice navigation. Browser speech recognition supplies the
          transcript; the machine interprets it using TypeSafe.
        </p>
      )}
      {consumer === "github" && (
        <button
          disabled={busy || offline}
          onClick={async () => {
            setBusy(true);
            try {
              const result = await request("/api/features/github", "POST", {});
              setMessage(`Connected to GitHub as ${result.login}.`);
            } catch (error) {
              setMessage(
                error instanceof Error ? error.message : "GitHub unavailable.",
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          Check GitHub access
        </button>
      )}
      <p role="status">{message}</p>
      {!nativeTerminal && !onboarding && modelChoices.length > 0 && (
        <label>
          Model{" "}
          <select
            value={selected}
            disabled={busy || offline}
            onChange={(e) => {
              const model = e.target.value;
              if (!model || revision === null) return;
              setSelected(model);
              setMessage(
                "Unsaved selection. Click Save selection to use this harness and model.",
              );
              setDraftSelection({
                machineId: machine.machineId,
                model,
                connectionRevision: revision,
              });
            }}
          >
            <option value="">Select a model</option>
            {modelChoices.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
        </label>
      )}
      {!nativeTerminal && !onboarding && modelChoices.length > 0 && (
        <button
          disabled={busy || offline || !selected || revision === null}
          onClick={() => {
            if (!selected || revision === null) return;
            setBusy(true);
            setMessage(
              "Syncing the connection with your machine. Your model choice will be saved automatically…",
            );
            setPendingSelection(
              draftSelection ?? {
                machineId: machine.machineId,
                model: selected,
                connectionRevision: revision,
              },
            );
          }}
        >
          {pendingSelection ? "Saving selection…" : "Save selection"}
        </button>
      )}
      {!nativeTerminal && !onboarding && models.length > 0 && (
        <p>
          Models available for {label}: {models.join(", ")}. Account access and
          usage limits are checked when a job runs.
        </p>
      )}
      {!onboarding && (
        <details className="connection-details">
          <summary>Connection details</summary>
          <p>
            Credentials are encrypted for your paired machine and stored there.
          </p>
          <p>
            Machine fingerprint: <code>{machine.fingerprint}</code>
          </p>
          <button
            disabled={busy || offline}
            onClick={() => void action("status")}
          >
            Check connection
          </button>
        </details>
      )}
      {nativeTerminal && !onboarding && (
        <p>
          {label} updates are included in machine updates.{" "}
          {onOpenUpdates ? (
            <button onClick={onOpenUpdates}>Check for updates</button>
          ) : (
            "Check Settings → Updates."
          )}
        </p>
      )}
    </section>
  );
}
