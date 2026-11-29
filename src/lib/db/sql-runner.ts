/**
 * Runs SQL against the Supabase database through the Management API
 * (POST https://api.supabase.com/v1/projects/{ref}/database/query), which only
 * needs HTTPS, so it works from Claude Code cloud sessions where raw Postgres
 * connections are blocked. `postgres-runner.ts` is the DATABASE_URL
 * alternative for a laptop or CI.
 *
 * No `server-only` import: scripts use this too. Credentials are passed in,
 * never read from the environment here, and never included in errors.
 */

export type SqlRow = Record<string, unknown>;

export interface SqlRunner {
  readonly via: "management-api" | "postgres";
  /** Where queries go, for messages (no credentials). */
  readonly target: string;
  /** Runs one or more statements as one transaction; returns the last statement's rows. */
  query<T = SqlRow>(sql: string): Promise<T[]>;
  close(): Promise<void>;
}

export class SqlRunnerError extends Error {
  readonly via: SqlRunner["via"];
  readonly status?: number;
  readonly endpoint?: string;
  /** True for HTTP 401/403: the token was rejected or lacks the permission. */
  readonly authFailure: boolean;

  constructor(
    message: string,
    details: { via: SqlRunner["via"]; status?: number; endpoint?: string; authFailure?: boolean; cause?: unknown },
  ) {
    super(message, { cause: details.cause });
    this.name = "SqlRunnerError";
    this.via = details.via;
    this.status = details.status;
    this.endpoint = details.endpoint;
    this.authFailure = details.authFailure ?? false;
  }
}

export const MANAGEMENT_API_BASE_URL = "https://api.supabase.com";

export function managementQueryEndpoint(projectRef: string): string {
  return `${MANAGEMENT_API_BASE_URL}/v1/projects/${encodeURIComponent(projectRef)}/database/query`;
}

/** Statuses worth retrying: rate limit and transient gateway errors. */
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

function apiErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed.message === "string") {
      return parsed.message.replace(/^Failed to run sql query:\s*/, "").trim();
    }
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return body.trim().slice(0, 500) || "(empty response)";
}

export interface ManagementApiRunnerOptions {
  accessToken: string;
  projectRef: string;
  timeoutMs?: number;
  retries?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function createManagementApiRunner(options: ManagementApiRunnerOptions): SqlRunner {
  const endpoint = managementQueryEndpoint(options.projectRef);
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const retries = options.retries ?? 3;

  return {
    via: "management-api",
    target: `POST ${endpoint}`,

    async query<T = SqlRow>(sql: string): Promise<T[]> {
      for (let attempt = 0; ; attempt++) {
        let response: Response;
        try {
          response = await doFetch(endpoint, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${options.accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ query: sql }),
            signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
          });
        } catch (err) {
          throw new SqlRunnerError(`Request to POST ${endpoint} failed: ${(err as Error).message}`, {
            via: "management-api",
            endpoint,
            cause: err,
          });
        }

        const body = await response.text();
        if (response.ok) return (body ? JSON.parse(body) : []) as T[];

        if (response.status === 401 || response.status === 403) {
          throw new SqlRunnerError(
            `HTTP ${response.status} from POST ${endpoint}: ${apiErrorMessage(body)}`,
            { via: "management-api", status: response.status, endpoint, authFailure: true },
          );
        }
        if (RETRYABLE_STATUSES.has(response.status) && attempt < retries) {
          await sleep(1_000 * 2 ** attempt);
          continue;
        }
        throw new SqlRunnerError(apiErrorMessage(body), {
          via: "management-api",
          status: response.status,
          endpoint,
        });
      }
    },

    async close() {},
  };
}

/** Quotes a value as an SQL string literal. */
export function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
