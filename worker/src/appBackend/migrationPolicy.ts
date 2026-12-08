export class MigrationPolicyError extends Error {
  constructor() {
    super(
      "Automatic promotion supports additive schema changes and inserts of new records. Removing or rewriting existing data requires explicit recovery tooling.",
    );
    this.name = "MigrationPolicyError";
  }
}

type Token = {
  kind: "word" | "identifier" | "literal" | "symbol";
  value: string;
};

// Split SQL statements without mistaking quoted semicolons or comments for SQL.
// SQLite remains the syntax/type/constraint validator; this only limits which
// kinds of schema changes and record additions can reach automatic promotion.
function statements(sql: string): Token[][] {
  const result: Token[][] = [];
  let current: Token[] = [];
  for (let i = 0; i < sql.length; ) {
    if (/\s/.test(sql[i])) {
      i++;
      continue;
    }
    if (sql.startsWith("--", i)) {
      const end = sql.indexOf("\n", i + 2);
      i = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (sql.startsWith("/*", i)) {
      const end = sql.indexOf("*/", i + 2);
      if (end < 0) throw new MigrationPolicyError();
      i = end + 2;
      continue;
    }
    if (sql[i] === ";") {
      if (current.length) result.push(current);
      current = [];
      i++;
      continue;
    }
    const quote = sql[i];
    if (["'", '"', "`", "["].includes(quote)) {
      const endQuote = quote === "[" ? "]" : quote;
      let value = "",
        closed = false;
      for (i++; i < sql.length; i++) {
        if (sql[i] === endQuote) {
          if (quote !== "[" && sql[i + 1] === endQuote) {
            value += endQuote;
            i++;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        value += sql[i];
      }
      if (!closed) throw new MigrationPolicyError();
      current.push({ kind: quote === "'" ? "literal" : "identifier", value });
      continue;
    }
    const word = /^[\p{L}_][\p{L}\p{N}_$]*/u.exec(sql.slice(i));
    if (word) {
      current.push({ kind: "word", value: word[0] });
      i += word[0].length;
    } else current.push({ kind: "symbol", value: sql[i++] });
  }
  if (current.length) result.push(current);
  return result;
}

export function assertAdditiveSql(sql: string): void {
  for (const tokens of statements(sql)) {
    let at = 0;
    const word = (value: string) => {
      const token = tokens[at];
      if (token?.kind !== "word" || token.value.toUpperCase() !== value)
        return false;
      at++;
      return true;
    };
    const identifier = () => {
      const token = tokens[at++];
      return (
        token &&
        ["word", "identifier"].includes(token.kind) &&
        !/^(?:sqlite_|_softbox_)/i.test(token.value)
      );
    };
    const ifNotExists = () => !word("IF") || (word("NOT") && word("EXISTS"));
    let allowed = false;
    if (word("ALTER")) {
      if (word("TABLE") && identifier() && word("ADD")) {
        word("COLUMN");
        allowed = Boolean(
          identifier() &&
          at < tokens.length &&
          !tokens
            .slice(at)
            .some(
              (t) =>
                t.kind === "word" &&
                ["AS", "GENERATED"].includes(t.value.toUpperCase()),
            ),
        );
      }
    } else if (word("INSERT")) {
      const conflict = !word("OR") || word("IGNORE");
      allowed = Boolean(
        conflict && word("INTO") && identifier() &&
        (tokens[at]?.value === "(" ||
          (tokens[at]?.kind === "word" &&
            ["VALUES", "SELECT", "DEFAULT"].includes(tokens[at].value.toUpperCase()))) &&
        !tokens.slice(at).some(token =>
          token.kind === "word" &&
          ["REPLACE", "UPDATE", "DELETE"].includes(token.value.toUpperCase())),
      );
    } else if (word("CREATE")) {
      if (word("TABLE")) {
        allowed = Boolean(
          ifNotExists() &&
          identifier() &&
          tokens[at]?.value === "(" &&
          !tokens
            .slice(at)
            .some(
              (t) =>
                t.kind === "word" &&
                ["AS", "SELECT", "GENERATED", "REPLACE"].includes(t.value.toUpperCase()),
            ),
        );
      } else if (word("INDEX")) {
        allowed = Boolean(
          ifNotExists() &&
          identifier() &&
          word("ON") &&
          identifier() &&
          tokens[at]?.value === "(",
        );
      }
    }
    if (!allowed) throw new MigrationPolicyError();
  }
}
export function hasReplacementConflict(sql: string) {
  return statements(sql).some(tokens => tokens.some((token, index) =>
    token.kind === "word" && token.value.toUpperCase() === "CONFLICT" &&
    tokens[index + 1]?.kind === "word" &&
    tokens[index + 1].value.toUpperCase() === "REPLACE",
  ));
}
