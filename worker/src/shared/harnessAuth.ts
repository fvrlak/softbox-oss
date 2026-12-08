// Account sign-in is opt-in for one verified WorkOS subject in staging.
// Regular enrollment uses API keys.
export function allowsAccountLogin(
  environment: string | undefined,
  ownerId: string,
) {
  const stagingOwner = process.env.SOFTBOX_STAGING_ACCOUNT_LOGIN_OWNER;
  return environment === "staging" && Boolean(stagingOwner) && ownerId === stagingOwner;
}
