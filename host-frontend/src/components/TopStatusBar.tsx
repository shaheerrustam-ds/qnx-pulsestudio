"use client";

import React from "react";
import { Activity, Cpu, HardDrive, ShieldAlert, ShieldCheck, Radio } from "lucide-react";
import type { PulseMode } from "@/types/telemetry";

interface TopStatusBarProps {
  qnxConnected: boolean;
  wsConnected: boolean;
  mode: PulseMode;
  cyclesPerSec: number;
  determinismScore: number;
}

export function TopStatusBar({
  qnxConnected,
  wsConnected,
  mode,
  cyclesPerSec,
  determinismScore,
}: TopStatusBarProps) {
  const ghz = cyclesPerSec > 0 ? (cyclesPerSec / 1e9).toFixed(2) : "—";
  const isLive = qnxConnected && wsConnected;
  const isChaos = mode === "CHAOS";

  const scoreColor =
    determinismScore >= 85
      ? "text-emerald-400 stroke-emerald-400"
      : determinismScore >= 55
      ? "text-amber-400 stroke-amber-400"
      : "text-rose-400 stroke-rose-400";

  const radius = 16;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (Math.max(0, Math.min(100, determinismScore)) / 100) * circumference;

  const modeBadgeStyles: Record<PulseMode, string> = {
    NORMAL: "border-cyan-500/40 bg-cyan-500/10 text-cyan-300",
    CHAOS: "border-rose-500/60 bg-rose-500/15 text-rose-300 shadow-[0_0_16px_rgba(244,63,94,0.35)]",
    FIX: "border-emerald-500/50 bg-emerald-500/15 text-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.25)]",
  };

  return (
    <header
      className={`sticky top-0 z-30 border-b backdrop-blur-md transition-colors duration-300 ${
        isChaos
          ? "border-rose-500/40 bg-[#0b0a14]/90"
          : "border-[#1e293b] bg-[#070b14]/90"
      }`}
    >
      <div className="mx-auto flex max-w-[1640px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        {/* Brand Identity */}
        <div className="flex items-center gap-3">
          <div
            className={`relative flex h-10 w-10 items-center justify-center rounded-xl border ${
              isChaos
                ? "border-rose-500/50 bg-rose-500/15 text-rose-400"
                : "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
            }`}
          >
            <Activity className="h-5 w-5" />
            {isLive && (
              <span
                className={`absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full ${
                  isChaos ? "bg-rose-500" : "bg-emerald-400"
                } animate-ping`}
              />
            )}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold tracking-tight text-slate-100 sm:text-lg">
                QNX PulseStudio
              </h1>
              <span className="hidden rounded border border-slate-700/80 bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-slate-400 sm:inline-block">
                SDP 8.0
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Real-Time Microkernel IPC Profiler &amp; Chaos Studio
            </p>
          </div>
        </div>

        {/* Live Telemetry Status Pills */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Connection Status Pill */}
          <div
            className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium ${
              isLive
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                : "border-rose-500/40 bg-rose-500/10 text-rose-300"
            }`}
          >
            <span className="relative flex h-2 w-2">
              {isLive && (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              )}
              <span
                className={`relative inline-flex h-2 w-2 rounded-full ${
                  isLive ? "bg-emerald-400" : "bg-rose-500"
                }`}
              />
            </span>
            <span className="font-mono text-[11px] tracking-wide">
              {isLive
                ? "QNX SDP 8.0 • QEMU x86_64 • CONNECTED"
                : wsConnected
                ? "QNX TARGET • DISCONNECTED"
                : "BACKEND WS • DISCONNECTED"}
            </span>
          </div>

          {/* Hardware Clock */}
          <div className="hidden items-center gap-1.5 rounded-lg border border-[#1e293b] bg-[#0f172a] px-2.5 py-1.5 text-xs text-slate-300 md:flex">
            <Cpu className="h-3.5 w-3.5 text-cyan-400" />
            <span className="text-slate-400">Clock</span>
            <span className="font-mono tabular-nums font-semibold text-slate-100">
              {ghz} GHz
            </span>
          </div>

          {/* /dev/pulse Resource Manager Badge */}
          <div className="hidden items-center gap-1.5 rounded-lg border border-[#1e293b] bg-[#0f172a] px-2.5 py-1.5 text-xs lg:flex">
            <HardDrive className={`h-3.5 w-3.5 ${isLive ? "text-emerald-400" : "text-slate-500"}`} />
            <span className="font-mono text-[11px] text-slate-300">/dev/pulse</span>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                isLive
                  ? "bg-emerald-500/15 text-emerald-300"
                  : "bg-slate-800 text-slate-500"
              }`}
            >
              {isLive ? "Mounted" : "Offline"}
            </span>
          </div>

          {/* Active Mode Pill */}
          <div
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-semibold tracking-wider ${modeBadgeStyles[mode]}`}
          >
            {mode === "CHAOS" ? (
              <ShieldAlert className="h-3.5 w-3.5 animate-pulse" />
            ) : mode === "FIX" ? (
              <ShieldCheck className="h-3.5 w-3.5" />
            ) : (
              <Radio className="h-3.5 w-3.5" />
            )}
            <span>MODE: {mode}</span>
          </div>

          {/* Determinism Score Ring */}
          <div className="flex items-center gap-2 rounded-lg border border-[#1e293b] bg-[#0f172a] px-3 py-1">
            <div className="relative flex h-9 w-9 items-center justify-center">
              <svg className="h-9 w-9 -rotate-90" viewBox="0 0 40 40">
                <circle
                  cx="20"
                  cy="20"
                  r={radius}
                  fill="none"
                  stroke="#1e293b"
                  strokeWidth="3.5"
                />
                <circle
                  cx="20"
                  cy="20"
                  r={radius}
                  fill="none"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  className={`transition-all duration-300 ${scoreColor}`}
                />
              </svg>
              <span className={`absolute font-mono text-[11px] font-bold tabular-nums ${scoreColor.split(" ")[0]}`}>
                {determinismScore}
              </span>
            </div>
            <div className="leading-tight">
              <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                Determinism
              </div>
              <div className="font-mono text-[11px] font-semibold text-slate-200 tabular-nums">
                {determinismScore}/100
              </div>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
