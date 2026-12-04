"use client";

import React from "react";
import { Gauge, TrendingUp, Zap, AlertTriangle, MessageSquareCode } from "lucide-react";
import type { PulseMode } from "@/types/telemetry";

interface KpiStripProps {
  currentUs: number;
  p99Us: number;
  maxUs: number;
  deadlineMisses: number;
  ipcMsgsTotal: number;
  mode: PulseMode;
}

const DEADLINE_US = 2500;

function fmtUs(val: number): string {
  if (!Number.isFinite(val)) return "0.0";
  return val >= 1000
    ? val.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    : val.toFixed(1);
}

export function KpiStrip({
  currentUs,
  p99Us,
  maxUs,
  deadlineMisses,
  ipcMsgsTotal,
  mode,
}: KpiStripProps) {
  const currentBreach = currentUs > DEADLINE_US;
  const p99Breach = p99Us > DEADLINE_US;
  const maxBreach = maxUs > DEADLINE_US;
  const hasMisses = deadlineMisses > 0;

  return (
    <section className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
      {/* 1. Current Latency */}
      <div
        className={`rounded-xl border bg-[#0f172a] p-3.5 transition-all ${
          currentBreach
            ? "border-rose-500/60 shadow-[0_0_24px_-6px_rgba(244,63,94,0.45)]"
            : currentUs > 1000
            ? "border-amber-500/40"
            : "border-[#1e293b]"
        }`}
      >
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <span>Current Latency</span>
          <Gauge
            className={`h-4 w-4 ${
              currentBreach
                ? "text-rose-400"
                : currentUs > 1000
                ? "text-amber-400"
                : "text-emerald-400"
            }`}
          />
        </div>
        <div className="mt-2 flex items-baseline gap-1.5">
          <span
            className={`font-mono text-2xl font-bold tabular-nums tracking-tight ${
              currentBreach
                ? "text-rose-400"
                : currentUs > 1000
                ? "text-amber-300"
                : "text-emerald-400"
            }`}
          >
            {fmtUs(currentUs)}
          </span>
          <span className="font-mono text-xs text-slate-400">µs</span>
        </div>
        <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
          <span>50 ms ADAS brake tick</span>
          <span className={`font-mono ${currentBreach ? "text-rose-400" : "text-emerald-400/80"}`}>
            {currentBreach ? "BREACH" : "NOMINAL"}
          </span>
        </div>
      </div>

      {/* 2. P99 Latency */}
      <div
        className={`rounded-xl border bg-[#0f172a] p-3.5 transition-all ${
          p99Breach ? "border-rose-500/45" : "border-[#1e293b]"
        }`}
      >
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <span>P99 Latency</span>
          <TrendingUp className={`h-4 w-4 ${p99Breach ? "text-rose-400" : "text-cyan-400"}`} />
        </div>
        <div className="mt-2 flex items-baseline gap-1.5">
          <span
            className={`font-mono text-2xl font-bold tabular-nums tracking-tight ${
              p99Breach
                ? "text-rose-400"
                : p99Us > 1000
                ? "text-amber-300"
                : "text-slate-100"
            }`}
          >
            {fmtUs(p99Us)}
          </span>
          <span className="font-mono text-xs text-slate-400">µs</span>
        </div>
        <div className="mt-1 text-[11px] text-slate-500">
          Rolling 256-sample tail
        </div>
      </div>

      {/* 3. Max Spike */}
      <div
        className={`rounded-xl border bg-[#0f172a] p-3.5 transition-all ${
          maxBreach && mode === "CHAOS" ? "border-rose-500/45" : "border-[#1e293b]"
        }`}
      >
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <span>Max Spike</span>
          <Zap className={`h-4 w-4 ${maxBreach ? "text-amber-400" : "text-slate-400"}`} />
        </div>
        <div className="mt-2 flex items-baseline gap-1.5">
          <span
            className={`font-mono text-2xl font-bold tabular-nums tracking-tight ${
              maxBreach ? "text-amber-300" : "text-slate-100"
            }`}
          >
            {fmtUs(maxUs)}
          </span>
          <span className="font-mono text-xs text-slate-400">µs</span>
        </div>
        <div className="mt-1 text-[11px] text-slate-500">
          Peak ClockCycles() delta
        </div>
      </div>

      {/* 4. Deadline Misses */}
      <div
        className={`rounded-xl border bg-[#0f172a] p-3.5 transition-all ${
          hasMisses && mode === "CHAOS"
            ? "border-rose-500/60 bg-rose-950/20"
            : hasMisses
            ? "border-amber-500/35"
            : "border-[#1e293b]"
        }`}
      >
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <span>Deadline Misses</span>
          <AlertTriangle
            className={`h-4 w-4 ${
              hasMisses ? "text-rose-400" : "text-emerald-400"
            }`}
          />
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <span
            className={`font-mono text-2xl font-bold tabular-nums tracking-tight ${
              hasMisses ? "text-rose-400" : "text-emerald-400"
            }`}
          >
            {deadlineMisses.toLocaleString("en-US")}
          </span>
          <span className="font-mono text-[11px] text-slate-400">&gt;2500 µs</span>
        </div>
        <div className="mt-1 text-[11px] text-slate-500">
          {hasMisses ? "Hard RT budget violated" : "Zero violations"}
        </div>
      </div>

      {/* 5. Native QNX IPC Msgs */}
      <div className="col-span-2 rounded-xl border border-[#1e293b] bg-[#0f172a] p-3.5 md:col-span-1">
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <span>Native QNX IPC Msgs</span>
          <MessageSquareCode className="h-4 w-4 text-cyan-400" />
        </div>
        <div className="mt-2 flex items-baseline gap-1.5">
          <span className="font-mono text-2xl font-bold tabular-nums tracking-tight text-cyan-300">
            {ipcMsgsTotal.toLocaleString("en-US")}
          </span>
          <span className="font-mono text-xs text-slate-400">msgs</span>
        </div>
        <div className="mt-1 text-[11px] text-slate-500">
          MsgSend() / MsgReply()
        </div>
      </div>
    </section>
  );
}
