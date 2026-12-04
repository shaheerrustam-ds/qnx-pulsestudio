"use client";

import React from "react";
import { Cpu, Lock, ShieldAlert, ShieldCheck, Layers } from "lucide-react";
import type { PulseMode, QnxThreadInfo } from "@/types/telemetry";

interface IpcTopologyProps {
  threads: QnxThreadInfo[];
  mode: PulseMode;
  qnxConnected: boolean;
}

function findThread(threads: QnxThreadInfo[], key: string): QnxThreadInfo | undefined {
  return threads.find((t) => t.name.includes(key));
}

function stateBadgeColor(state: string): string {
  switch (state) {
    case "STATE_MUTEX":
      return "border-rose-500/50 bg-rose-500/15 text-rose-300";
    case "STATE_RUNNING":
      return "border-emerald-500/50 bg-emerald-500/15 text-emerald-300";
    case "STATE_READY":
      return "border-amber-500/50 bg-amber-500/15 text-amber-300";
    case "STATE_RECEIVE":
    case "STATE_SEND":
    case "STATE_REPLY":
      return "border-cyan-500/40 bg-cyan-500/10 text-cyan-300";
    default:
      return "border-slate-700 bg-slate-800/80 text-slate-300";
  }
}

export function IpcTopology({ threads, mode, qnxConnected }: IpcTopologyProps) {
  const tIpc = findThread(threads, "ipc_actuator");
  const tBrake = findThread(threads, "brake_control");
  const tSensor = findThread(threads, "sensor_fusion");
  const tLogger = findThread(threads, "telemetry_logger");
  const tResmgr = findThread(threads, "resmgr_dev_pulse");

  const isChaos = mode === "CHAOS";
  const isFix = mode === "FIX";

  const loggerBoosted =
    tLogger !== undefined && tLogger.priority > tLogger.real_priority;

  return (
    <div
      className={`rounded-xl border bg-[#0f172a] p-4 transition-all ${
        isChaos ? "border-rose-500/50" : "border-[#1e293b]"
      }`}
    >
      {/* Header */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/10 text-indigo-400">
            <Layers className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Live QNX Microkernel IPC &amp; Priority Topology
            </h2>
            <p className="text-xs text-slate-400">
              CPU 0 Real-Time Scheduling Lanes, Shared Bus Mutex &amp; /dev/pulse Resource Manager
            </p>
          </div>
        </div>

        {/* Dynamic Status Callout */}
        {isChaos ? (
          <div className="flex items-center gap-1.5 rounded-md border border-rose-500/50 bg-rose-500/15 px-2.5 py-1 font-mono text-[11px] font-semibold text-rose-300">
            <ShieldAlert className="h-3.5 w-3.5 animate-pulse" />
            PRIORITY INVERSION BOTTLENECK ACTIVE
          </div>
        ) : isFix ? (
          <div className="flex items-center gap-1.5 rounded-md border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1 font-mono text-[11px] font-semibold text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            PTHREAD_PRIO_INHERIT BOOST ACTIVE
          </div>
        ) : (
          <div className="flex items-center gap-1.5 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 font-mono text-[11px] font-medium text-cyan-300">
            <Cpu className="h-3.5 w-3.5" />
            CPU 0 DETERMINISTIC IPC FLOW
          </div>
        )}
      </div>

      {/* Topology Diagram Canvas */}
      <div className="rounded-lg border border-[#1e293b] bg-[#070b14]/80 p-3.5">
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          {/* Left 8 cols: CPU 0 RT Threads + Shared Bus Mutex + SVG Connections */}
          <div className="xl:col-span-8">
            <div className="mb-2 flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-slate-500">
              <span>QNX Neutrino Kernel — CPU 0 Runmask (0x1)</span>
              <span>Mutex Protocol: {isFix ? "PTHREAD_PRIO_INHERIT" : "PTHREAD_PRIO_NONE"}</span>
            </div>

            {/* Row 1: Critical ADAS IPC Pair (Prio 61 <-> Prio 60) */}
            <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-11">
              {/* Thread 1: IPC Server */}
              <div className="sm:col-span-5 rounded-lg border border-cyan-500/35 bg-[#0f172a] p-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-bold text-cyan-300">
                    PRIO {tIpc?.priority ?? 61} • FIFO
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    TID {tIpc?.tid ?? "—"}
                  </span>
                </div>
                <div className="mt-1 truncate font-mono text-xs font-semibold text-slate-100">
                  ipc_actuator_server
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-1">
                  <span className="text-[10px] text-slate-400">MsgReceive/Reply</span>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${stateBadgeColor(
                      tIpc?.state ?? "STATE_RECEIVE"
                    )}`}
                  >
                    {tIpc?.state ?? "STATE_RECEIVE"}
                  </span>
                </div>
              </div>

              {/* IPC Channel Arrow */}
              <div className="flex flex-col items-center justify-center sm:col-span-1">
                <svg className="h-6 w-12 sm:h-10 sm:w-full" viewBox="0 0 60 28">
                  <line
                    x1="4"
                    y1="14"
                    x2="56"
                    y2="14"
                    stroke={isChaos ? "#fb7185" : "#22d3ee"}
                    strokeWidth="2"
                    strokeDasharray="5 3"
                    className={qnxConnected ? "animate-dash-flow" : ""}
                  />
                  <polygon
                    points="2,14 9,10 9,18"
                    fill={isChaos ? "#fb7185" : "#22d3ee"}
                  />
                  <polygon
                    points="58,14 51,10 51,18"
                    fill={isChaos ? "#fb7185" : "#22d3ee"}
                  />
                </svg>
                <span className="font-mono text-[9px] text-cyan-400/80">IPC</span>
              </div>

              {/* Thread 2: Brake Control Loop */}
              <div
                className={`sm:col-span-5 rounded-lg border p-2.5 transition-all ${
                  isChaos
                    ? "border-rose-500/70 bg-rose-950/25 shadow-[0_0_20px_-6px_rgba(244,63,94,0.5)]"
                    : "border-emerald-500/40 bg-[#0f172a]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`font-mono text-[11px] font-bold ${
                      isChaos ? "text-rose-300" : "text-emerald-300"
                    }`}
                  >
                    PRIO {tBrake?.priority ?? 60} • FIFO
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    TID {tBrake?.tid ?? "—"}
                  </span>
                </div>
                <div className="mt-1 truncate font-mono text-xs font-semibold text-slate-100">
                  brake_control_loop
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-1">
                  <span className="text-[10px] text-slate-400">
                    {isChaos ? "Starved on Mutex" : "Critical 50ms Loop"}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${stateBadgeColor(
                      tBrake?.state ?? "STATE_NANOSLEEP"
                    )}`}
                  >
                    {tBrake?.state ?? "STATE_NANOSLEEP"}
                  </span>
                </div>
              </div>
            </div>

            {/* Shared Mutex Bus Bar */}
            <div className="my-2.5 flex items-center justify-center">
              <div
                className={`flex w-full items-center justify-between rounded-lg border px-3 py-1.5 font-mono text-[11px] transition-all ${
                  isChaos
                    ? "border-rose-500/60 bg-rose-500/15 text-rose-200"
                    : isFix
                    ? "border-emerald-500/50 bg-emerald-500/12 text-emerald-200"
                    : "border-slate-700/80 bg-slate-900/90 text-slate-300"
                }`}
              >
                <div className="flex items-center gap-2">
                  <Lock className="h-3.5 w-3.5" />
                  <span className="font-semibold">shared_bus_mutex</span>
                </div>
                <span className="text-[10px]">
                  {isChaos
                    ? "PTHREAD_PRIO_NONE — P60 Blocked by P10 → Preempted by P30!"
                    : isFix
                    ? "PTHREAD_PRIO_INHERIT — Kernel Boosts Owner P10 → P60"
                    : "Uncontended (Deterministic Bus)"}
                </span>
              </div>
            </div>

            {/* Row 2: Medium & Low Contenders (Prio 30 & Prio 10) */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {/* Thread 3: Sensor Fusion Worker */}
              <div
                className={`rounded-lg border p-2.5 transition-all ${
                  isChaos
                    ? "border-amber-500/60 bg-amber-950/20"
                    : isFix
                    ? "border-slate-700 bg-[#0f172a]"
                    : "border-[#1e293b] bg-[#0f172a]/70 opacity-80"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-bold text-amber-300">
                    PRIO {tSensor?.priority ?? 30} • RR
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    TID {tSensor?.tid ?? "—"}
                  </span>
                </div>
                <div className="mt-1 truncate font-mono text-xs font-semibold text-slate-100">
                  sensor_fusion_worker
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-1">
                  <span className="text-[10px] text-slate-400">
                    {isChaos
                      ? "Preempting P10 (20ms burn)"
                      : isFix
                      ? "Preempted by Boosted P60"
                      : "Idle (Normal Mode)"}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${stateBadgeColor(
                      tSensor?.state ?? "STATE_NANOSLEEP"
                    )}`}
                  >
                    {tSensor?.state ?? "STATE_NANOSLEEP"}
                  </span>
                </div>
              </div>

              {/* Thread 4: Telemetry Logger */}
              <div
                className={`rounded-lg border p-2.5 transition-all ${
                  isChaos
                    ? "border-rose-500/50 bg-rose-950/20"
                    : isFix
                    ? "border-emerald-500/50 bg-emerald-950/20"
                    : "border-[#1e293b] bg-[#0f172a]/70 opacity-80"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`font-mono text-[11px] font-bold ${
                        isFix || loggerBoosted ? "text-emerald-300" : "text-slate-300"
                      }`}
                    >
                      PRIO {tLogger?.priority ?? 10}
                      {loggerBoosted ? ` (↑ from ${tLogger?.real_priority})` : " • RR"}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-slate-500">
                    TID {tLogger?.tid ?? "—"}
                  </span>
                </div>
                <div className="mt-1 truncate font-mono text-xs font-semibold text-slate-100">
                  telemetry_logger
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-1">
                  <span className="text-[10px] text-slate-400">
                    {isChaos
                      ? "Holding Mutex (1.2ms) — Starved"
                      : isFix
                      ? "Inherits P60 on Contention"
                      : "Idle (Normal Mode)"}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${stateBadgeColor(
                      tLogger?.state ?? "STATE_NANOSLEEP"
                    )}`}
                  >
                    {tLogger?.state ?? "STATE_NANOSLEEP"}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Right 4 cols: QNX Resource Manager (/dev/pulse) + Telemetry Path */}
          <div className="flex flex-col justify-between rounded-lg border border-[#1e293b] bg-[#0f172a]/90 p-3 xl:col-span-4">
            <div>
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
                  QNX Resource Manager
                </span>
                <span className="font-mono text-[10px] text-slate-500">
                  TID {tResmgr?.tid ?? "—"} • P{tResmgr?.priority ?? 35}
                </span>
              </div>
              <div className="mt-1.5 flex items-center justify-between rounded-md border border-emerald-500/30 bg-[#070b14] px-2.5 py-2">
                <span className="font-mono text-sm font-bold text-emerald-300">
                  /dev/pulse
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${stateBadgeColor(
                    tResmgr?.state ?? "STATE_RECEIVE"
                  )}`}
                >
                  {tResmgr?.state ?? "STATE_RECEIVE"}
                </span>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
                Custom QNX <code className="text-slate-300">resmgr_attach()</code>{" "}
                character device serving live JSON snapshots on{" "}
                <code className="text-emerald-300">cat /dev/pulse</code>, alongside{" "}
                <code className="text-cyan-300">/proc/&lt;pid&gt;/as</code> kernel inspection.
              </p>
            </div>

            <div className="mt-3 space-y-1.5 border-t border-[#1e293b] pt-2.5 font-mono text-[10px]">
              <div className="flex items-center justify-between text-slate-400">
                <span>TCP Telemetry Stream</span>
                <span className="text-cyan-300">0.0.0.0:9090 (5 Hz)</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>Kernel Inspector API</span>
                <span className="text-slate-200">DCMD_PROC_TIDSTATUS</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>Cycle Timer Source</span>
                <span className="text-slate-200">ClockCycles()</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
