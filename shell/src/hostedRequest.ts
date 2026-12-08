export async function request(
  path: string,
  method = "GET",
  input?: unknown,
  signal?: AbortSignal,
) {
  const response = await fetch(path, {
    method,
    signal,
    headers: input ? { "Content-Type": "application/json" } : {},
    body: input ? JSON.stringify(input) : undefined,
  });
  const value = await response.json().catch(() => null);
  if (!response.ok)
    throw new HostedRequestError(
      value?.error ?? "Request failed.",
      response.status,
    );
  if (value === null) throw new Error("Invalid server response.");
  return value;
}
export class HostedRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
