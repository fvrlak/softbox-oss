import { useEffect, useState } from "react";
import { ConvexHttpClient } from "convex/browser";

type Request = { codeHash: string; publicKeyFingerprint: string; providerRef: string; ownerId: string };
const storageKey = "softbox.staging.pairing";
export function pendingMachinePairing(): boolean {
  if (location.hostname !== "staging.softbox.ai") return false;
  const value = new URLSearchParams(location.hash.slice(1)).get("pair");
  if (value) {
    try {
      const request = JSON.parse(value) as Request;
      if (!/^[a-f0-9]{64}$/.test(request.codeHash) ||
          !/^[a-f0-9]{64}$/.test(request.publicKeyFingerprint) ||
          !/^[a-z0-9-]+$/.test(request.providerRef) || !/^user_[A-Za-z0-9]+$/.test(request.ownerId))
        throw new Error();
      sessionStorage.setItem(storageKey, JSON.stringify(request));
      history.replaceState(null, "", location.pathname);
    } catch { return false; }
  }
  return Boolean(sessionStorage.getItem(storageKey));
}

// Small bootstrap ceremony; the full provider/settings experience is Phase 5.
// Only public hashes travel through this page. Owner authentication stays in the
// WorkOS session and the machine redeems its secret locally.
export function MachinePairing({ url }: { url: string }) {
  const [session, setSession] = useState<{accessToken: string; user: {id: string; email: string}} | null>(null);
  const [message, setMessage] = useState("Checking your sign-in…");
  const [busy, setBusy] = useState(false);
  const [paired, setPaired] = useState(false);
  const request = JSON.parse(sessionStorage.getItem(storageKey)!) as Request;
  useEffect(() => {
    void fetch("/api/session").then(async response => {
      if (response.status === 401) { setMessage("Sign in to pair your staging machine."); return; }
      if (!response.ok) throw new Error();
      const value = await response.json();
      if (value.user.id !== request.ownerId) {
        setMessage("This invitation belongs to a different account. Sign out and use your staging owner account.");
        return;
      }
      setSession(value);
      setMessage("Confirm the machine fingerprint below matches the one provided for this setup.");
    }).catch(() => setMessage("Could not check your session. Reload this page to retry."));
  }, [request.ownerId]);
  async function pair() {
    if (!session || busy) return;
    setBusy(true);
    try {
      const client = new ConvexHttpClient(url);
      client.setAuth(session.accessToken);
      const workspaceId = await client.mutation("machines:provision" as any, {});
      const status = await client.query("machines:status" as any, {});
      if (!status.activeMachineId) {
        await client.mutation("machines:resetPrototype" as any, { workspaceId });
        await client.mutation("machines:beginPairing" as any, {
          codeHash: request.codeHash, publicKeyFingerprint: request.publicKeyFingerprint,
          provider: "daytona", providerRef: request.providerRef,
        });
      }
      setMessage("Approved. Waiting for your machine to connect…");
      for (let attempt = 0; attempt < 120; attempt++) {
        const next = await client.query("machines:status" as any, {});
        if (next.machines.some((machine: any) => machine._id === next.activeMachineId &&
          machine.providerRef === request.providerRef && machine.publicKeyFingerprint === request.publicKeyFingerprint &&
          machine.revokedAt === undefined)) {
          setPaired(true);
          setMessage("Machine paired. The release is now installing and checking the runtime. You can keep this page open until setup finishes.");
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
      setMessage("Your approval was recorded. The machine has not connected yet; the setup operator can retry redemption.");
    } catch {
      setMessage("Pairing could not finish. Your session may have expired, or the workspace may already be paired. Reload to check again.");
    } finally { setBusy(false); }
  }
  return <main style={{minHeight:"100vh",display:"grid",placeItems:"center",background:"#111",color:"#eee",fontFamily:"system-ui",padding:24}}>
    <section style={{maxWidth:620,width:"100%",lineHeight:1.6}}>
      <h1>Pair your staging machine</h1>
      <p>{message}</p>
      {session && <>
        <p>Signed in as <strong>{session.user.email}</strong></p>
        <p>Daytona machine: <code>{request.providerRef}</code></p>
        <p>Fingerprint:<br/><code style={{overflowWrap:"anywhere"}}>{request.publicKeyFingerprint}</code></p>
        {!paired && <>
          <p>This starts the Phase 1 staging baseline. It removes the old staging app records left behind when the prototype sandbox was deleted.</p>
          <button disabled={busy} onClick={() => void pair()}>{busy ? "Pairing…" : "Reset old staging records and pair"}</button>
        </>}
      </>}
      {!session && <a href="/auth/login" style={{color:"#93c5fd"}}>Sign in</a>}
      {paired && <button onClick={() => {sessionStorage.removeItem(storageKey);location.assign("/");}}>Open staging desktop</button>}
    </section>
  </main>;
}
