/**
 * Splits a whole number across weights so the parts are whole numbers that
 * add up to exactly `total` (largest-remainder method). Ties go to the
 * earlier weight, so the result is deterministic.
 */
export function allocateByWeight(total: number, weights: readonly number[]): number[] {
  if (!Number.isInteger(total) || total < 0) throw new Error(`total must be a whole number >= 0, got ${total}`);
  if (weights.length === 0) {
    if (total === 0) return [];
    throw new Error("cannot allocate a positive total across no weights");
  }
  if (weights.some((w) => !Number.isFinite(w) || w < 0)) throw new Error("weights must be finite and >= 0");
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) {
    if (total === 0) return weights.map(() => 0);
    throw new Error("cannot allocate a positive total across zero weights");
  }

  const exact = weights.map((w) => (total * w) / sum);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, remainder: x - Math.floor(x) }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  for (let k = 0; left > 0; k++, left--) parts[order[k % order.length].i]++;
  return parts;
}

/** ISO date (YYYY-MM-DD) plus a number of days. */
export function addDays(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new Error(`not an ISO date: ${isoDate}`);
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}
