import * as pg from "pg";

const FORBIDDEN =
  /\b(insert|update|delete|drop|alter|truncate|grant|revoke|copy|create|merge|vacuum|call|do|execute)\b/i;

const { builtins, getTypeParser } = pg.types;

/**
 * Row values as the strict parsing in rows.ts expects them. `numeric` stays a
 * decimal string so no cost passes through a float. `timestamptz` becomes a
 * UTC ISO string, because pg returns a Date by default.
 */
export const rowTypes: pg.CustomTypesConfig = {
  getTypeParser(oid, format) {
    const parse = getTypeParser(oid, format);
    if (oid === builtins.NUMERIC) {
      return (value: string) => value;
    }
    if (oid === builtins.TIMESTAMPTZ) {
      return (value: string) => {
        const parsed: unknown = parse(value);
        return parsed instanceof Date ? parsed.toISOString() : parsed;
      };
    }
    return parse;
  },
};

export function assertSelectOnly(sql: string): void {
  const stripped = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*$/gm, " ").trim();
  if (!/^(select|with)\b/i.test(stripped)) {
    throw new Error("Report SQL must be a single SELECT or WITH query.");
  }
  if (stripped.includes(";")) {
    throw new Error("Report SQL must not contain a semicolon.");
  }
  if (FORBIDDEN.test(stripped)) {
    throw new Error("Report SQL contains a statement that is not read-only.");
  }
}

function redact(message: string): string {
  return message.replace(/postgres(?:ql)?:\/\/\S+/gi, "postgresql://redacted");
}

export async function queryReadOnly(
  databaseUrl: string,
  sql: string,
  params: readonly string[],
): Promise<Record<string, unknown>[]> {
  assertSelectOnly(sql);

  const client = new pg.Client({
    connectionString: databaseUrl,
    statement_timeout: 30_000,
    application_name: "finops-analysis-bot",
    types: rowTypes,
  });
  await client.connect();

  try {
    await client.query("begin read only");
    const result = await client.query(sql, [...params]);
    await client.query("commit");
    return result.rows;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    const message = error instanceof Error ? error.message : "query failed";
    throw new Error(redact(message));
  } finally {
    await client.end();
  }
}
