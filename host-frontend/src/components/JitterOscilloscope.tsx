"use client";

import React, { useMemo } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Waves } from "lucide-react";
import type { PulseMode, TelemetryFrame } from "@/types/telemetry";

interface JitterOscilloscopeProps {
  frames: TelemetryFrame[];
  mode: PulseMode;
  avgUs: number;
}

interface ChartPoint {
  idx: number;
  timeLabel: string;
  current_us: number;
  mode: PulseMode;
}

function formatTime(ms: number): string {
  if (!ms) return "--:--:--";
  const d = new Date(ms);
  return d.toLocaleTimeString("en-US", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function JitterOscilloscope({
  frames,
  mode,
  avgUs,
}: JitterOscilloscopeProps) {
  const data = useMemo<ChartPoint[]>(() => {
    const windowFrames = frames.slice(-60);
    return windowFrames.map((f, i) => ({
      idx: i,
      timeLabel: formatTime(f.timestamp_ms),
      current_us: Number(f.current_us.toFixed(2)),
      mode: f.mode,
    }));
  }, [frames]);

  const peakInWindow = useMemo(() => {
    return data.reduce((acc, p) => Math.max(acc, p.current_us), 0);
  }, [data]);

  const yMax = Math.max(3500, Math.ceil((peakInWindow * 1.18) / 1000) * 1000);

  const isChaos = mode === "CHAOS";
  const strokeColor = isChaos
    ? "#fb7185"
    : mode === "FIX"
    ? "#34d399"
    : "#38bdf8";

  return (
    <div
      className={`rounded-xl border bg-[#0f172a] p-4 transition-all ${
        isChaos ? "border-rose-500/50 chaos-glow" : "border-[#1e293b]"
      }`}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div
            className={`flex h-8 w-8 items-center justify-center rounded-lg border ${
              isChaos
                ? "border-rose-500/40 bg-rose-500/15 text-rose-400"
                : "border-cyan-500/30 bg-cyan-500/10 text-cyan-400"
            }`}
          >
            <Waves className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Microsecond Jitter Oscilloscope
            </h2>
            <p className="text-xs text-slate-400">
              Live Prio-60 Brake Loop Latency (Last 60 Frames • 5 Hz Stream)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 font-mono text-xs">
          <div className="rounded-md border border-[#1e293b] bg-[#070b14] px-2.5 py-1 text-slate-300 tabular-nums">
            AVG:{" "}
            <span className="font-semibold text-slate-100">
              {avgUs.toFixed(1)} µs
            </span>
          </div>
          <div className="flex items-center gap-1.5 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-rose-300">
            <span className="h-0.5 w-3 border-t-2 border-dashed border-rose-400" />
            <span>DEADLINE 2,500 µs</span>
          </div>
        </div>
      </div>

      <div className="h-[260px] w-full rounded-lg border border-[#1e293b]/80 bg-[#070b14]/70 p-2">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={data}
            margin={{ top: 10, right: 24, left: 0, bottom: 0 }}
          >
            <defs>
              <linearGradient id="pulseLatencyFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={strokeColor} stopOpacity={0.38} />
                <stop offset="95%" stopColor={strokeColor} stopOpacity={0.02} />
              </linearGradient>
            </defs>

            <CartesianGrid
              stroke="#1e293b"
              strokeDasharray="3 3"
              vertical={false}
            />

            <XAxis
              dataKey="timeLabel"
              tick={{ fill: "#64748b", fontSize: 10, fontFamily: "var(--font-jetbrains-mono)" }}
              axisLine={{ stroke: "#1e293b" }}
              tickLine={false}
              minTickGap={32}
            />

            <YAxis
              domain={[0, yMax]}
              tick={{ fill: "#64748b", fontSize: 10, fontFamily: "var(--font-jetbrains-mono)" }}
              axisLine={{ stroke: "#1e293b" }}
              tickLine={false}
              width={56}
              tickFormatter={(v: number) => `${v.toLocaleString()}`}
            />

            <Tooltip
              isAnimationActive={false}
              contentStyle={{
                backgroundColor: "#0b1222",
                borderColor: "#334155",
                borderRadius: "0.5rem",
                fontSize: "12px",
                fontFamily: "var(--font-jetbrains-mono)",
              }}
              labelStyle={{ color: "#94a3b8" }}
              formatter={(value: unknown) => [
                `${Number(value).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} µs`,
                "Brake Latency",
              ]}
            />

            <ReferenceLine
              y={2500}
              stroke="#f43f5e"
              strokeWidth={1.75}
              strokeDasharray="6 4"
              label={{
                value: "HARD DEADLINE (2500 µs)",
                position: "insideTopRight",
                fill: "#fda4af",
                fontSize: 10,
                fontFamily: "var(--font-jetbrains-mono)",
              }}
            />

            <Area
              type="monotone"
              dataKey="current_us"
              stroke={strokeColor}
              strokeWidth={2.2}
              fill="url(#pulseLatencyFill)"
              isAnimationActive={false}
              dot={false}
              activeDot={{ r: 4, strokeWidth: 0, fill: strokeColor }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
