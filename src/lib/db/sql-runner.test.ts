import { describe, expect, it } from "vitest";

import { SqlRunnerError, createManagementApiRunner, sqlLiteral } from "@/lib/db/sql-runner";

const ENDPOINT = "https://api.supabase.com/v1/projects/abcdefgh/database/query";

function runnerWith(responses: Array<{ status: number; body: string }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const runner = createManagementApiRunner({
    accessToken: "sbp_test_token",
    projectRef: "abcdefgh",
    sleep: async () => {},
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const next = responses.shift()!;
      return new Response(next.body, { status: next.status });
    }) as typeof fetch,
  });
  return { runner, calls };
}

describe("Management API runner", () => {
  it("posts the query and returns the rows", async () => {
    const { runner, calls } = runnerWith([{ status: 201, body: '[{"ok":1}]' }]);

    await expect(runner.query("select 1 as ok")).resolves.toEqual([{ ok: 1 }]);
    expect(calls[0].url).toBe(ENDPOINT);
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ query: "select 1 as ok" });
  });

  it("stops on 401/403 and names the exact endpoint, without the token", async () => {
    const { runner } = runnerWith([{ status: 403, body: '{"message":"Missing permission"}' }]);

    const error = (await runner.query("select 1").catch((e: unknown) => e)) as SqlRunnerError;
    expect(error).toBeInstanceOf(SqlRunnerError);
    expect(error.authFailure).toBe(true);
    expect(error.message).toBe(`HTTP 403 from POST ${ENDPOINT}: Missing permission`);
    expect(error.message).not.toContain("sbp_test_token");
  });

  it("returns the database error text without the API's prefix", async () => {
    const { runner } = runnerWith([
      { status: 400, body: '{"message":"Failed to run sql query: ERROR:  22012: division by zero\\n"}' },
    ]);
    await expect(runner.query("select 1/0")).rejects.toThrow(/^ERROR: {2}22012: division by zero$/);
  });

  it("retries a rate limit, then succeeds", async () => {
    const { runner, calls } = runnerWith([
      { status: 429, body: "Too many requests" },
      { status: 201, body: "[]" },
    ]);
    await expect(runner.query("select 1")).resolves.toEqual([]);
    expect(calls).toHaveLength(2);
  });
});

describe("sqlLiteral", () => {
  it("doubles single quotes", () => {
    expect(sqlLiteral("it's")).toBe("'it''s'");
  });
});
