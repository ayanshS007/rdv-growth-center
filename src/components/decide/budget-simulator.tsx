"use client";

import { useMemo, useState } from "react";

import { AssumptionTag } from "@/components/assumption-tag";
import { formatCount, formatInr } from "@/lib/format";
import { BUDGET_MOVE_ASSUMPTION, simulateBudgetMove } from "@/lib/metrics/decide";
import type { CampaignMetrics } from "@/lib/metrics/engine";

/** Move Rs X from campaign A to B; projected attendees at each campaign's cost per attendee (metrics layer). */
export function BudgetSimulator({ campaigns }: { campaigns: CampaignMetrics[] }) {
  const movable = campaigns.filter((c) => c.cost_per_attendee.status === "ok");
  const [fromId, setFrom] = useState(movable[0]?.campaign_id ?? "");
  const [toId, setTo] = useState(movable[1]?.campaign_id ?? "");
  const [amount, setAmount] = useState(10_000);
  const result = useMemo(() => simulateBudgetMove(campaigns, { fromId, toId, amountInr: amount }), [campaigns, fromId, toId, amount]);
  const label = (c: CampaignMetrics) => `${c.campaign_name ?? c.campaign_id} (${formatInr(c.cost_per_attendee.value, 0)} / attendee)`;
  const select = "h-9 rounded-md border bg-background px-2 text-sm";

  if (movable.length < 2) return <p className="text-sm text-muted-foreground">Fewer than two campaigns have a modelled cost per attendee.</p>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          Move
          <input
            type="number"
            min={0}
            step={1000}
            value={amount}
            onChange={(e) => setAmount(Number(e.target.value))}
            className={`${select} w-32`}
            aria-label="Amount in rupees"
          />
        </label>
        <label className="flex flex-col gap-1">
          from
          <select className={select} value={fromId} onChange={(e) => setFrom(e.target.value)}>
            {movable.map((c) => (
              <option key={c.campaign_id} value={c.campaign_id}>{label(c)}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          to
          <select className={select} value={toId} onChange={(e) => setTo(e.target.value)}>
            {movable.map((c) => (
              <option key={c.campaign_id} value={c.campaign_id}>{label(c)}</option>
            ))}
          </select>
        </label>
      </div>
      {result.ok ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label={`Attendees lost from ${fromId}`} value={`−${formatCount(result.attendeesLost)}`} detail={`${formatInr(amount)} ÷ ${formatInr(result.fromCostPerAttendee, 2)}`} />
          <Stat label={`Attendees gained in ${toId}`} value={`+${formatCount(result.attendeesGained)}`} detail={`${formatInr(amount)} ÷ ${formatInr(result.toCostPerAttendee, 2)}`} />
          <Stat
            label="Net projected attendees"
            value={`${result.netAttendees >= 0 ? "+" : "−"}${formatCount(Math.abs(result.netAttendees))}`}
            detail={result.netAttendees >= 0 ? "The move adds attendees" : "The move loses attendees"}
          />
        </div>
      ) : (
        <p className="text-sm text-destructive">{result.error}</p>
      )}
      {result.exceedsSourceSpend && (
        <p className="text-sm text-amber-700 dark:text-amber-300">The amount is more than {fromId} spent in the range.</p>
      )}
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <AssumptionTag title={BUDGET_MOVE_ASSUMPTION} /> {BUDGET_MOVE_ASSUMPTION}
      </p>
    </div>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-muted-foreground">{detail}</div>
    </div>
  );
}
