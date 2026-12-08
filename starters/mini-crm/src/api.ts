export type HostedApi = {
  request(path: string, init?: RequestInit): Promise<Response>;
};
let hostedApi: HostedApi | undefined;
let hostedMode = false;
export function bindApi(api: HostedApi | undefined, hosted = true) {
  hostedApi = api;
  hostedMode = hosted;
}
export async function api<T>(path: string, body?: unknown): Promise<T> {
  if (hostedMode && !hostedApi) throw new Error("App connection unavailable");
  const response = await (hostedApi ? hostedApi.request : fetch)(
    `/api/${path}`,
    {
      signal: AbortSignal.timeout(10000),
      ...(body !== undefined
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    },
  );
  if (!response.ok)
    throw new Error(
      "Could not save or load your data. Your input is retained; try again.",
    );
  return response.json();
}
