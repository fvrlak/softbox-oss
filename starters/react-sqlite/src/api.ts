export type HostedApi = {
  request(path: string, init?: RequestInit): Promise<Response>;
};
let hostedApi: HostedApi | undefined;
let hostedMode = false;
export function bindApi(api: HostedApi | undefined, hosted = true) {
  hostedApi = api;
  hostedMode = hosted;
}
export type Note = { id: number; text: string };
export async function api<T>(
  path: "health" | "notes",
  body?: { text: string },
  signal?: AbortSignal,
): Promise<T> {
  if (hostedMode && !hostedApi)
    throw new Error("Hosted database connection unavailable");
  const request = hostedApi ? hostedApi.request : fetch;
  const response = await request(`/api/${path}`, {
    signal: signal ?? AbortSignal.timeout(10000),
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok)
    throw new Error(
      "Database unavailable. Your input is still here; try again.",
    );
  return response.json();
}
