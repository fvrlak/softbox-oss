// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openCodeResumeArgs } from "../../src/runner/openCodeResume";
it("opens fresh apps normally and resumes only the latest root session for this app", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-resume-"));
  const file = join(root, "native.db");
  try {
    expect(openCodeResumeArgs(file, "/workspace")).toEqual([]);
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE session(id TEXT, directory TEXT, parent_id TEXT, time_archived INTEGER, time_updated INTEGER)");
    const put = db.prepare("INSERT INTO session VALUES (?, ?, ?, ?, ?)");
    put.run("ses_old", "/workspace", null, null, 1);
    put.run("ses_latest", "/workspace", null, null, 2);
    put.run("ses_child", "/workspace", "ses_latest", null, 3);
    put.run("ses_archived", "/workspace", null, 4, 4);
    put.run("ses_other", "/other", null, null, 5);
    db.close();
    expect(openCodeResumeArgs(file, "/workspace")).toEqual(["--session", "ses_latest"]);
    expect(openCodeResumeArgs(file, "/fresh")).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
