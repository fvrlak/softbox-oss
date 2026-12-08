import { WorkOS } from "@workos-inc/node";
import { EncryptJWT, jwtDecrypt } from "jose";
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export function authConfig() {
  const environment = process.env.SOFTBOX_ENVIRONMENT;
  if (environment !== "staging" && environment !== "production")
    throw new Error("Hosted environment is not configured.");
  const origin =
    environment === "staging"
      ? "https://staging.softbox.ai"
      : "https://app.softbox.ai";
  const password = process.env.WORKOS_COOKIE_PASSWORD;
  if (
    !password ||
    password.length < 32 ||
    !process.env.WORKOS_CLIENT_ID ||
    !process.env.WORKOS_API_KEY
  )
    throw new Error("WorkOS is not configured.");
  return {
    environment,
    origin,
    password,
    clientId: process.env.WORKOS_CLIENT_ID,
    workos: new WorkOS(process.env.WORKOS_API_KEY, {
      clientId: process.env.WORKOS_CLIENT_ID,
    }),
  };
}
export const sessionCookie = "__Host-softbox-session";
const flowCookie = "__Host-softbox-login";
function cookies(req: IncomingMessage) {
  return Object.fromEntries(
    (req.headers.cookie ?? "").split(";").map((part) => {
      const i = part.indexOf("=");
      return [part.slice(0, i).trim(), part.slice(i + 1)];
    }),
  );
}
export function setCookie(
  res: ServerResponse,
  name: string,
  value: string,
  age: number,
) {
  const old = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", [
    ...(Array.isArray(old) ? old : old ? [String(old)] : []),
    `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`,
  ]);
}
export async function beginLogin(res: ServerResponse) {
  const config = authConfig();
  const login = await config.workos.userManagement.getAuthorizationUrlWithPKCE({
    provider: "authkit",
    redirectUri: `${config.origin}/auth/callback`,
  });
  const key = createHash("sha256").update(config.password).digest();
  const flow = await new EncryptJWT({
    state: login.state,
    verifier: login.codeVerifier,
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setAudience(config.clientId)
    .setExpirationTime("10m")
    .encrypt(key);
  setCookie(res, flowCookie, flow, 600);
  res.writeHead(302, { Location: login.url }).end();
}
export async function finishLogin(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
) {
  const config = authConfig();
  const key = createHash("sha256").update(config.password).digest();
  const { payload } = await jwtDecrypt(cookies(req)[flowCookie] ?? "", key, {
    audience: config.clientId,
  });
  setCookie(res, flowCookie, "", 0);
  if (
    !payload.state ||
    payload.state !== url.searchParams.get("state") ||
    typeof payload.verifier !== "string" ||
    !url.searchParams.get("code")
  )
    throw new Error("Invalid login callback.");
  const result = await config.workos.userManagement.authenticateWithCode({
    code: url.searchParams.get("code")!,
    codeVerifier: payload.verifier,
    session: { sealSession: true, cookiePassword: config.password },
  });
  if (!result.sealedSession) throw new Error("Login did not create a session.");
  setCookie(res, sessionCookie, result.sealedSession, 7 * 86400);
  res.writeHead(302, { Location: "/" }).end();
}
export async function authenticate(req: IncomingMessage, res: ServerResponse) {
  const config = authConfig();
  const data = cookies(req)[sessionCookie];
  if (!data) return null;
  let session = config.workos.userManagement.loadSealedSession({
    sessionData: data,
    cookiePassword: config.password,
  });
  let result = await session.authenticate();
  if (!result.authenticated) {
    const refreshed = await session.refresh();
    if (!refreshed.authenticated || !refreshed.sealedSession) return null;
    setCookie(res, sessionCookie, refreshed.sealedSession, 7 * 86400);
    session = config.workos.userManagement.loadSealedSession({
      sessionData: refreshed.sealedSession,
      cookiePassword: config.password,
    });
    result = await session.authenticate();
  }
  return result.authenticated ? { ...result, session } : null;
}
