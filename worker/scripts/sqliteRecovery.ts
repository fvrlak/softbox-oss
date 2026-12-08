import { parseArgs } from "node:util";
import {
  RecoveryError,
  backupPrefix,
  restoreRecoveryBackup,
  uploadRecoveryBackup,
} from "../src/appBackend/recovery";
import {
  createBackupStore,
  loadBackupStorage,
} from "../src/appBackend/backupStorage";

// Environment is supplied explicitly by the operator; no implicit hosted env load.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "data-root": { type: "string" },
    workspace: { type: "string" },
    app: { type: "string" },
    version: { type: "string" },
    digest: { type: "string" },
    "object-key": { type: "string" },
    destination: { type: "string" },
  },
});
try {
  const [command] = positionals;
  if (
    positionals.length !== 1 ||
    !["backup", "restore"].includes(command) ||
    !values.workspace ||
    !values.app
  )
    throw new RecoveryError(
      "Use backup|restore --workspace ID --app ID (see docs/sqlite-recovery.md)",
    );
  const config = loadBackupStorage();
  const store = createBackupStore(config);
  const binding = {
    dataRoot: values["data-root"] ?? values.destination ?? "",
    workspaceId: values.workspace,
    appId: values.app,
  };
  const prefix = backupPrefix(binding);
  if (command === "backup") {
    if (!values["data-root"] || !values.version || !values.digest)
      throw new RecoveryError(
        "Backup requires --data-root, --version and --digest from the active central version",
      );
    console.log(
      JSON.stringify(
        await uploadRecoveryBackup(
          store,
          binding,
          { id: values.version, digest: values.digest },
          config.encryptionKey,
          config.retentionDays,
        ),
      ),
    );
  } else {
    const objectKey = values["object-key"];
    if (
      !values.destination ||
      !objectKey?.startsWith(prefix) ||
      !/^\d+-[a-f0-9-]{36}\.sbbackup$/.test(objectKey.slice(prefix.length))
    )
      throw new RecoveryError(
        "Restore requires a matching --object-key and a new --destination root",
      );
    console.log(
      JSON.stringify(
        await restoreRecoveryBackup(
          await store.get(objectKey),
          config.encryptionKey,
          values.destination,
          binding,
        ),
      ),
    );
  }
} catch (error) {
  // Provider errors can contain endpoint/auth details. Do not print credentials or records.
  if (error instanceof RecoveryError) console.error(error.message);
  console.error(
    "SQLite recovery operation failed. No live replacement was performed. Check arguments, private backup configuration, storage access and the recovery runbook.",
  );
  process.exitCode = 1;
}
