import { useEffect, useState } from "react";
import { useConvex } from "convex/react";
import { request } from "./hostedRequest";

export function VpsSetupForm({
  setup,
  disabled = false,
  compact = false,
  formId,
  onBusyChange,
}: {
  setup: any;
  disabled?: boolean;
  compact?: boolean;
  formId?: string;
  onBusyChange?: (busy: boolean) => void;
}) {
  const convex = useConvex();
  const [auth, setAuth] = useState<"key" | "password">("key");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const running = setup?.state === "running";
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  return (
    <section className="space-y-3">
      {!compact && (
        <p>
          Enter your server details. Softbox installs everything and connects it
          automatically.
        </p>
      )}
      {!compact && (
        <p>
          Use an Ubuntu or Debian x86-64 VPS with administrator access and at
          least 25 GiB disk space. SSH and incoming ports 80 and 443 must be
          reachable.
        </p>
      )}
      {running ? (
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setMessage("");
            try {
              await convex.mutation("vpsSetup:cancel" as any, {});
            } catch {
              setMessage("Could not stop setup. Try again.");
            } finally {
              setBusy(false);
            }
          }}
        >
          Stop setup
        </button>
      ) : (
        <form
          id={formId}
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const input = {
              host: String(data.get("host")),
              username: String(data.get("username")),
              port: Number(data.get("port") || 22),
              auth,
              secret: String(data.get("secret")),
              ...(auth === "key"
                ? { passphrase: String(data.get("passphrase") || "") }
                : {}),
            };
            // Remove secrets from the form immediately, including when the request fails.
            for (const name of ["secret", "passphrase"]) {
              const field = form.elements.namedItem(
                name,
              ) as HTMLInputElement | null;
              if (field) field.value = "";
            }
            setBusy(true);
            setMessage("");
            try {
              await request("/api/connections/vps", "POST", input);
              setMessage("Connecting to your server…");
            } catch (error) {
              setMessage(
                error instanceof Error
                  ? error.message
                  : "Could not start setup.",
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <fieldset disabled={busy || disabled} className="space-y-3">
            <label className="block">
              Server IP address{" "}
              <input
                name="host"
                required
                placeholder="203.0.113.10"
                defaultValue={setup?.host ?? ""}
                autoComplete="off"
              />
            </label>
            <label className="block">
              SSH username{" "}
              <input
                name="username"
                required
                defaultValue={setup?.username ?? "root"}
                autoComplete="off"
              />
            </label>
            <label className="block">
              Sign in using{" "}
              <select
                value={auth}
                onChange={(e) => setAuth(e.target.value as typeof auth)}
              >
                <option value="key">SSH private key</option>
                <option value="password">Password</option>
              </select>
            </label>
            <label className="block">
              {auth === "key" ? "SSH private key" : "SSH password"}
              {auth === "key" ? (
                <textarea
                  key="key"
                  name="secret"
                  required
                  rows={5}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Paste your private key"
                />
              ) : (
                <input
                  key="password"
                  name="secret"
                  type="password"
                  required
                  autoComplete="new-password"
                />
              )}
            </label>
            <details>
              <summary>Additional SSH options</summary>
              <label className="block">
                SSH port{" "}
                <input
                  name="port"
                  type="number"
                  min={1}
                  max={65535}
                  defaultValue={setup?.port ?? 22}
                  required
                />
              </label>
              {auth === "key" && (
                <label className="block">
                  Private key passphrase (if set){" "}
                  <input
                    name="passphrase"
                    type="password"
                    autoComplete="new-password"
                  />
                </label>
              )}
            </details>
            <p>
              SSH credentials are used only for setup and deleted when it
              finishes or stops. For a key login, the account must be root or
              have passwordless sudo.
            </p>
            {!compact && (
              <button type="submit">
                {busy
                  ? "Connecting…"
                  : setup?.state === "error"
                    ? "Retry connection"
                    : "Connect VPS"}
              </button>
            )}
          </fieldset>
        </form>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
