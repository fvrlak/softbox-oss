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
          db.prepare("SELECT count(*) AS count FROM contacts").get() !==
          undefined,
      }),
    },
    {
      method: "GET",
      path: "/api/crm",
      parse: () => undefined,
      handle: (db) => ({
        contacts: db.prepare("SELECT * FROM contacts ORDER BY id").all(),
        deals: db.prepare("SELECT * FROM deals ORDER BY id DESC").all(),
      }),
    },
    {
      method: "POST",
      path: "/api/contacts/add",
      parse: (raw) => {
        const v = object(raw);
        const email = text(v.email);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
          throw new InputError("Invalid email");
        return { name: text(v.name), company: text(v.company), email };
      },
      handle: (db, raw) => {
        const v = raw as { name: string; company: string; email: string };
        db.prepare(
          "INSERT INTO contacts(name,company,email) VALUES (?,?,?)",
        ).run(v.name, v.company, v.email);
        return { ok: true };
      },
    },
    {
      method: "POST",
      path: "/api/deals/add",
      parse: (raw) => {
        const v = object(raw);
        if (
          !Number.isSafeInteger(v.value) ||
          Number(v.value) < 0 ||
          Number(v.value) > 1000000000
        )
          throw new InputError("Invalid value");
        return {
          title: text(v.title),
          contact_id: id(v.contact_id),
          value: Number(v.value),
        };
      },
      handle: (db, raw) => {
        const v = raw as { title: string; contact_id: number; value: number };
        if (!db.prepare("SELECT id FROM contacts WHERE id=?").get(v.contact_id))
          throw new InputError("Unknown contact");
        db.prepare(
          "INSERT INTO deals(title,contact_id,value,stage) VALUES (?,?,?,'Lead')",
        ).run(v.title, v.contact_id, v.value);
        return { ok: true };
      },
    },
    {
      method: "POST",
      path: "/api/deals/stage",
      parse: (raw) => {
        const v = object(raw);
        return {
          id: id(v.id),
          stage: choice(v.stage, [
            "Lead",
            "Qualified",
            "Proposal",
            "Won",
            "Lost",
          ]),
        };
      },
      handle: (db, raw) => {
        const v = raw as { id: number; stage: string };
        db.prepare("UPDATE deals SET stage=? WHERE id=?").run(v.stage, v.id);
        return { ok: true };
      },
    },
    {
      method: "POST",
      path: "/api/deals/delete",
      parse: (raw) => id(object(raw).id),
      handle: (db, id) => {
        db.prepare("DELETE FROM deals WHERE id=?").run(id as number);
        return { ok: true };
      },
    },
  ],
} satisfies AppBackend;
