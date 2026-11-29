import { Client } from "pg";

import { type SqlRow, type SqlRunner, SqlRunnerError } from "@/lib/db/sql-runner";

/**
 * A SqlRunner over a direct Postgres connection (DATABASE_URL, the Supabase
 * session pooler). For a laptop or CI: Claude Code cloud sessions cannot open
 * raw Postgres connections, so they use the Management API runner instead.
 */
export async function createPostgresRunner(connectionString: string): Promise<SqlRunner> {
  const url = new URL(connectionString);
  const target = `postgres://${url.hostname}:${url.port || "5432"}`;
  const client = new Client({
    connectionString,
    // When the URL sets sslmode, pg follows it. Otherwise the connection is
    // encrypted, but the certificate is not verified, because Supabase signs
    // pooler certificates with its own CA. To verify, download that CA from
    // the Supabase dashboard and add `sslmode=verify-full&sslrootcert=...`.
    ssl: /[?&]sslmode=/.test(connectionString) ? undefined : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15_000,
  });

  try {
    await client.connect();
  } catch (err) {
    throw new SqlRunnerError(`Could not connect to ${target}: ${(err as Error).message}`, {
      via: "postgres",
      cause: err,
    });
  }

  return {
    via: "postgres",
    target,
    async query<T = SqlRow>(sql: string): Promise<T[]> {
      try {
        // A multi-statement string runs as one implicit transaction and
        // returns one result per statement.
        const result = await client.query(sql);
        const last = Array.isArray(result) ? result.at(-1) : result;
        return (last?.rows ?? []) as T[];
      } catch (err) {
        const code = (err as { code?: string }).code;
        throw new SqlRunnerError(`${code ? `${code}: ` : ""}${(err as Error).message}`, {
          via: "postgres",
          cause: err,
        });
      }
    },
    close: () => client.end(),
  };
}
