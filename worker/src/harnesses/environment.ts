export function cleanAgentEnvironment(
  input: NodeJS.ProcessEnv,
): Record<string, string> {
  // Give subprocesses only operating-system essentials, never operator/provider
  // credentials inherited from the worker's environment.
  const allowed = [
    "PATH",
    "HOME",
    "USER",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "SHELL",
    "TERM",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
  ];
  return Object.fromEntries(
    allowed.flatMap((name) => (input[name] ? [[name, input[name]!]] : [])),
  );
}
