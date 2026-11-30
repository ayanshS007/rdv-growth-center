"use client";

import { Bar, BarChart, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { formatCount } from "@/lib/format";

export interface FunnelBar {
  label: string;
  count: number;
}

/** People stages of the funnel (identified to attended, plus unique visitors). */
export function FunnelChart({ data }: { data: FunnelBar[] }) {
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ left: 24, right: 24 }}>
          
          <XAxis type="number" tickFormatter={(v: number) => formatCount(v)} />
          <YAxis type="category" dataKey="label" width={140} />
          <Tooltip formatter={(v) => formatCount(Number(v))} />
          <Bar dataKey="count" name="People" fill="#3651D4" radius={[0, 4, 4, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface TrendPoint {
  date: string;
  registered: number;
  registration_goal: number | null;
  identified: number;
  identified_goal: number | null;
}

/** Cumulative registrations and identified people per day, with the target in force on each day. */
export function TrendChart({ data }: { data: TrendPoint[] }) {
  return (
    <div className="h-72 w-full">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ left: 8, right: 24 }}>
          
          <XAxis dataKey="date" minTickGap={32} />
          <YAxis tickFormatter={(v: number) => formatCount(v)} />
          <Tooltip formatter={(v) => formatCount(Number(v))} />
          <Legend />
          <Line type="monotone" dataKey="registered" name="Registered (cumulative)" stroke="#3651D4" dot={false} strokeWidth={2} />
          <Line type="stepAfter" dataKey="registration_goal" name="Registration target" stroke="#3651D4" strokeDasharray="6 4" dot={false} />
          <Line type="monotone" dataKey="identified" name="Identified (cumulative)" stroke="#1F2A7A" dot={false} strokeWidth={2} />
          <Line type="stepAfter" dataKey="identified_goal" name="Identified target" stroke="#1F2A7A" strokeDasharray="6 4" dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
