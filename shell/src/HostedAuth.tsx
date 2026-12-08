import { useCallback, useEffect, useState, type ReactNode } from "react";
import "./HostedAuth.css";
import { PowerScreen } from "./PowerScreen";
import { BiosScreen } from "./BiosScreen";
import { SetupWizard } from "./SetupWizard";
import { request } from "./hostedRequest";
import {
  ConvexProviderWithAuth,
  type ConvexReactClient,
  useQuery,
} from "convex/react";

type Session = { user: { id: string; email: string }; accessToken: string };
function useWorkosAuth() {
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setLoading] = useState(true);
  const fetchAccessToken = useCallback(async () => {
    try {
      const value = await request("/api/session");
      setSession(value);
      return value.accessToken;
    } catch {
      setSession(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void fetchAccessToken();
  }, [fetchAccessToken]);
  return { isLoading, isAuthenticated: Boolean(session), fetchAccessToken };
}
export function HostedAuth({
  client,
  children,
}: {
  client: ConvexReactClient;
  children: ReactNode;
}) {
  return (
    <ConvexProviderWithAuth client={client} useAuth={useWorkosAuth}>
      <SessionGate>{children}</SessionGate>
    </ConvexProviderWithAuth>
  );
}
import { useConvexAuth } from "convex/react";
function SessionGate({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const status = useQuery(
    "connections:status" as any,
    isAuthenticated ? {} : "skip",
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const setup = useQuery(
    "daytonaSetup:status" as any,
    isAuthenticated ? {} : "skip",
  );
  const vpsSetup = useQuery(
    "vpsSetup:status" as any,
    isAuthenticated ? {} : "skip",
  );
  if (isLoading)
    return (
      <EntryScreen>
        <p role="status">Checking session...</p>
      </EntryScreen>
    );
  if (!isAuthenticated)
    return (
      <EntryScreen>
        <p>Sign in to open your workspace.</p>
        <a className="underline underline-offset-4" href="/auth/login">
          Sign in with WorkOS
        </a>
      </EntryScreen>
    );
  if (!status)
    return (
      <EntryScreen>
        <p role="status">Reading workspace configuration...</p>
      </EntryScreen>
    );
  const configured = Boolean(
    status.workspace && status.machineProvider && vpsSetup?.state !== "running",
  );
  const runningSetup =
    vpsSetup?.state === "running"
      ? vpsSetup
      : setup?.state === "running"
        ? setup
        : null;
  return (
    <>
      {configured && !status.onboardingRequired ? (
        <PowerScreen>{children}</PowerScreen>
      ) : (
        <EntryScreen>
          <p className="hosted-setup__description">
            Softbox needs a machine to run your apps and store your files.
          </p>
          {runningSetup && <p role="status">{runningSetup.message}</p>}
          <button
            className="hosted-setup__button"
            type="button"
            onClick={() => setSettingsOpen(true)}
          >
            {runningSetup ? "View setup" : configured ? "Continue setup" : "Set up machine"}
          </button>
        </EntryScreen>
      )}
      <SetupWizard open={settingsOpen} onOpenChange={setSettingsOpen} connection={status} />
    </>
  );
}
function EntryScreen({
  children,
  footer,
}: {
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="power-bios min-h-dvh">
      <BiosScreen footer={footer}>
        <div className="power-bios__identification space-y-4">{children}</div>
      </BiosScreen>
    </main>
  );
}
