import {
  InputError,
  type AppBackend,
} from "../../../worker/src/appBackend/contract";

export default {
  contractVersion: 1,
  operations: [
    {
      method: "GET",
      path: "/api/health",
      parse: () => undefined,
      handle: (db) => ({
        connected:
          db.prepare("SELECT count(*) AS count FROM notes").get() !== undefined,
      }),
    },
    {
      method: "GET",
      path: "/api/notes",
      parse: () => undefined,
      handle: (db) => ({
        notes: db.prepare("SELECT id, text FROM notes ORDER BY id").all(),
      }),
    },
    {
      method: "POST",
      path: "/api/notes",
      parse(input) {
        if (
          !input ||
          typeof input !== "object" ||
          Array.isArray(input) ||
          Object.keys(input).some((key) => key !== "text")
        )
          throw new InputError("Expected only a note text");
        const text = (input as { text?: unknown }).text;
        if (typeof text !== "string" || !text.trim() || text.length > 2000)
          throw new InputError("Note must contain 1–2000 characters");
        return text.trim();
      },
      handle(db, text) {
        const result = db
          .prepare("INSERT INTO notes (text) VALUES (?)")
          .run(text as string);
        return { id: Number(result.lastInsertRowid), text };
      },
    },
  ],
} satisfies AppBackend;
