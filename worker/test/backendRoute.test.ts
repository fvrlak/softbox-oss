import { expect, test } from "vitest";
import { removeMachineRewriteParameter } from "../src/shared/backendRoute";
const path =
  "/__softbox/app-backend/app_sqlitephase5/version123/live/api/health";
const capture = path.slice("/__softbox/".length);
test("strips only the matching Vercel rewrite capture before validation and forwarding", () => {
  const url = new URL(path, "https://staging.softbox.ai");
  url.searchParams.set("path", capture);
  removeMachineRewriteParameter(url);
  expect(url.pathname).toBe(path);
  expect(url.search).toBe("");
  removeMachineRewriteParameter(url);
  expect(url.search).toBe("");
});
test("database selectors, mismatched captures, duplicates and other query input remain rejected", () => {
  for (const query of [
    "path=other.sqlite",
    "database=other.sqlite",
    "path=" + encodeURIComponent(capture) + "&database=other.sqlite",
    "path=" +
      encodeURIComponent(capture) +
      "&path=" +
      encodeURIComponent(capture),
  ]) {
    const url = new URL(path + "?" + query, "https://staging.softbox.ai");
    removeMachineRewriteParameter(url);
    expect(url.search).not.toBe("");
    expect(url.pathname).toBe(path);
  }
  const other = new URL(
    "https://staging.softbox.ai/artifacts/example.js?path=example.js",
  );
  removeMachineRewriteParameter(other);
  expect(other.search).toBe("?path=example.js");
});
test("strips the hosting rewrite capture for force quit while retaining untrusted query input", () => {
  const path = "/__softbox/quit-codex-for-update";
  const valid = new URL(path + "?path=quit-codex-for-update", "https://staging.softbox.ai");
  removeMachineRewriteParameter(valid);
  expect(valid.search).toBe("");
  for (const query of [
    "path=other", "path=quit-codex-for-update&path=quit-codex-for-update",
    "path=quit-codex-for-update&revision=999", "machineId=other",
  ]) {
    const url = new URL(path + "?" + query, "https://staging.softbox.ai");
    removeMachineRewriteParameter(url);
    expect(url.search).not.toBe("");
  }
});
