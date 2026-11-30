"use client";

import { Area, AreaChart, Bar, BarChart, Cell, LabelList, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { formatCount } from "@/lib/format";

const NAVY = "#1F2A7A";
const BLUE = "#3651D4";
const LIME = "#E3EE7C";
const RED = "#C8372D";

export function Sparkline({ data, color = BLUE }: { data: number[]; color?: string }) {
  if (data.length < 2) return <div className="h-8 text-[11px] text-muted-foreground">No series yet</div>;
  const points = data.map((v, i) => ({ i, v }));
  return (
    <div className="h-8 w-full">
      <ResponsiveContainer>
        <AreaChart data={points} margin={{ top: 2, bottom: 2, left: 0, right: 0 }}>
          <Area type="monotone" dataKey="v" stroke={color} fill={color} fillOpacity={0.15} strokeWidth={1.5} dot={false} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface FunnelStageBar {
  label: string;
  count: number;
  conversion: string;
  bottleneck: boolean;
}

/** Horizontal funnel bars with the conversion from the stage before; the bottleneck stage is red. */
export function FunnelBars({ data }: { data: FunnelStageBar[] }) {
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ left: 8, right: 96, top: 4, bottom: 4 }}>
          <XAxis type="number" hide />
          <YAxis type="category" dataKey="label" width={130} tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: NAVY }} />
          <Tooltip formatter={(v) => formatCount(Number(v))} cursor={{ fill: "#EEF1FB" }} />
          <Bar dataKey="count" radius={[0, 6, 6, 0]} isAnimationActive={false}>
            {data.map((d) => (
              <Cell key={d.label} fill={d.bottleneck ? RED : BLUE} />
            ))}
            <LabelList
              dataKey="count"
              position="right"
              content={(props) => {
                const { x, y, width, height, index } = props as { x: number; y: number; width: number; height: number; index: number };
                const d = data[index];
                return (
                  <text x={x + width + 6} y={y + height / 2 + 4} fontSize={12} fill={d.bottleneck ? RED : NAVY}>
                    {formatCount(d.count)}
                    {d.conversion ? ` · ${d.conversion}` : ""}
                  </text>
                );
              }}
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface TrendRow {
  date: string;
  actual: number;
  target: number | null;
}

/** Cumulative actual as an area, the target in force each day as a dashed line. */
export function TrendArea({ data, label }: { data: TrendRow[]; label: string }) {
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer>
        <AreaChart data={data} margin={{ left: 0, right: 12, top: 8, bottom: 0 }}>
          <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={40} tick={{ fontSize: 11, fill: "#5B6280" }} />
          <YAxis tickLine={false} axisLine={false} width={56} tick={{ fontSize: 11, fill: "#5B6280" }} tickFormatter={(v: number) => formatCount(v)} />
          <Tooltip formatter={(v) => formatCount(Number(v))} />
          <Area type="monotone" dataKey="actual" name={label} stroke={BLUE} fill={BLUE} fillOpacity={0.18} strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line type="stepAfter" dataKey="target" name="Target" stroke={NAVY} strokeDasharray="6 4" dot={false} strokeWidth={1.5} isAnimationActive={false} />
          <Area type="stepAfter" dataKey="target" name="Target" stroke={NAVY} strokeDasharray="6 4" fill="none" dot={false} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export const PALETTE = { NAVY, BLUE, LIME, RED };
