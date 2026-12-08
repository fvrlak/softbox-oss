import type { AuthConfig } from "convex/server";

const clientId = process.env.WORKOS_CLIENT_ID;
// Local development remains usable without WorkOS. Hosted deployments must set
// WORKOS_CLIENT_ID before provisioning their workspace.
export default {
  providers: clientId
    ? [
        {
          type: "customJwt" as const,
          issuer: `https://api.workos.com/user_management/${clientId}`,
          algorithm: "RS256" as const,
          jwks: `https://api.workos.com/sso/jwks/${clientId}`,
        },
      ]
    : [],
} satisfies AuthConfig;
