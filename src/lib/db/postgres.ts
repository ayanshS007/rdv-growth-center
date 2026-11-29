import "server-only";

import { Client } from "pg";

import { requireEnv } from "@/lib/env";

/**
 * Opens a direct Postgres connection through DATABASE_URL (the Supabase
 * session pooler), runs `fn`, and always closes the connection.
 *
 * Use it for migrations, imports and health checks. App reads and writes go
 * through the Supabase client in `@/lib/supabase/server`.
 */
export async function withPostgres<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const connectionString = requireEnv("DATABASE_URL").DATABASE_URL;
  const client = new Client({
    connectionString,
    // When the URL sets sslmode, pg follows it. Otherwise the connection is
    // encrypted, but the certificate is not verified, because Supabase signs
    // pooler certificates with its own CA. To verify, download that CA from
    // the Supabase dashboard and add `sslmode=verify-full&sslrootcert=...`
    // to DATABASE_URL.
    ssl: /[?&]sslmode=/.test(connectionString) ? undefined : { rejectUnauthorized: false },
    connectionTimeoutMillis: 10_000,
    query_timeout: 10_000,
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}
