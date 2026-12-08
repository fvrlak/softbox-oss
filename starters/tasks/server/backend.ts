import { InputError, type AppBackend } from "./contract";
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new InputError("Expected an object");
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 200): string {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new InputError("Invalid text");
  return value.trim();
}
function id(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    throw new InputError("Invalid identity");
  return Number(value);
}
function choice(value: unknown, choices: string[]): string {
  if (typeof value !== "string" || !choices.includes(value))
    throw new InputError("Invalid status");
  return value;
}
export default {
  contractVersion: 1,
  operations: [
    {
      method: "GET",
      path: "/api/health",
      parse: () => undefined,
      handle: (db) => ({
        connected:
          db.prepare("SELECT count(*) AS count FROM tasks").get() !== undefined,
      }),
    },
    {
      method: "GET",
      path: "/api/tasks",
      parse: () => undefined,
      handle: (db) => ({
        tasks: db.prepare("SELECT * FROM tasks ORDER BY id DESC").all(),
      }),
    },
    {
      method: "POST",
      path: "/api/tasks/add",
      parse: (raw) => text(object(raw).title),
      handle: (db, title) => {
        db.prepare("INSERT INTO tasks(title,status) VALUES (?, 'To do')").run(
          title as string,
        );
        return { ok: true };
      },
    },
    {
      method: "POST",
      path: "/api/tasks/status",
      parse: (raw) => {
        const v = object(raw);
        return {
          id: id(v.id),
          status: choice(v.status, ["To do", "In progress", "Done"]),
        };
      },
      handle: (db, raw) => {
        const v = raw as { id: number; status: string };
        db.prepare("UPDATE tasks SET status=? WHERE id=?").run(v.status, v.id);
        return { ok: true };
      },
    },
    {
      method: "POST",
      path: "/api/tasks/delete",
      parse: (raw) => id(object(raw).id),
      handle: (db, id) => {
        db.prepare("DELETE FROM tasks WHERE id=?").run(id as number);
        return { ok: true };
      },
    },
  ],
} satisfies AppBackend;
