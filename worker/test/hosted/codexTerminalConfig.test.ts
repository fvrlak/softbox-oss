// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { initializeTerminalConfig } from "../../src/harnesses/store";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  chown: vi.fn(async () => {}),
}));
const homes: string[] = [];
afterEach(async () => {
  await Promise.all(
    homes.splice(0).map((home) => rm(home, { recursive: true, force: true })),
  );
});
async function fixture(contents?: string) {
  const home = await mkdtemp(join(tmpdir(), "native-codex-config-"));
  homes.push(home);
  const path = join(home, "config.toml");
  if (contents !== undefined) await writeFile(path, contents);
  return { home, path };
}

it("creates private Full Access defaults and preserves them on a later startup", async () => {
  const { home, path } = await fixture();
  await initializeTerminalConfig(home);
  const first = await readFile(path, "utf8");
  expect(parse(first)).toEqual({
    approval_policy: "never",
    sandbox_mode: "danger-full-access",
  });
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  await initializeTerminalConfig(home);
  expect(await readFile(path, "utf8")).toBe(first);
});

it("adds defaults without changing model, hooks, tables or multiline instructions", async () => {
  const original = `# My native settings\nmodel = "gpt-6-astra"\ndeveloper_instructions = '''\n[example]\napproval_policy = "on-request"\n'''\n[features]\nhooks = true\n`;
  const { home, path } = await fixture(original);
  await initializeTerminalConfig(home);
  const result = await readFile(path, "utf8");
  expect(result.endsWith(original)).toBe(true);
  const parsed = parse(result);
  expect(parsed.model).toBe("gpt-6-astra");
  expect(parsed.features).toEqual({ hooks: true });
  expect(parsed.approval_policy).toBe("never");
  expect(parsed.sandbox_mode).toBe("danger-full-access");
});

it.each([
  'approval_policy = "on-request"\nsandbox_mode = "read-only"\n',
  'default_permissions = ":workspace"\n',
])("preserves explicitly saved permission settings: %s", async (original) => {
  const { home, path } = await fixture(original);
  await initializeTerminalConfig(home);
  expect(await readFile(path, "utf8")).toBe(original);
});

it("rejects invalid private config without overwriting or exposing its contents", async () => {
  const original = 'model = "private-unclosed-config';
  const { home, path } = await fixture(original);
  await expect(initializeTerminalConfig(home)).rejects.toThrow(
    "Native Codex config.toml is invalid.",
  );
  await expect(initializeTerminalConfig(home)).rejects.not.toThrow(
    "private-unclosed-config",
  );
  expect(await readFile(path, "utf8")).toBe(original);
});

it("does not follow a config symlink outside the private native home", async () => {
  const { home, path } = await fixture();
  const other = await fixture('model = "untouched"\n');
  await symlink(other.path, path);
  await expect(initializeTerminalConfig(home)).rejects.toThrow();
  expect(await readFile(other.path, "utf8")).toBe('model = "untouched"\n');
});
