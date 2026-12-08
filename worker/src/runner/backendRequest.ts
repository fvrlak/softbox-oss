import { readFile } from "node:fs/promises";
let input = "";
for await (const chunk of process.stdin) {
  input += chunk;
  if (input.length > 16000) throw new Error("Request too large");
}
const { method, path, body } = JSON.parse(input);
if (!["GET", "POST"].includes(method) || !/^\/api\/[a-z0-9/-]+$/.test(path))
  throw new Error("Invalid request");
const { url, token } = JSON.parse(await readFile("/tmp/backend.json", "utf8"));
const response = await fetch(url + path, {
  method,
  body,
  headers: {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  },
  signal: AbortSignal.timeout(10000),
  redirect: "error",
});
const chunks: Uint8Array[] = [];
let bytes = 0;
const reader = response.body!.getReader();
for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  bytes += value.length;
  if (bytes > 1_000_000) throw new Error("Response too large");
  chunks.push(value);
}
console.log(
  JSON.stringify({
    status: response.status,
    body: Buffer.concat(chunks).toString("utf8"),
  }),
);
