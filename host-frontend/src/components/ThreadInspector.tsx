"use client";

import React, { useMemo, useState } from "react";
import { Cpu, ArrowUpRight } from "lucide-react";
import type { QnxThreadInfo } from "@/types/telemetry";

interface ThreadInspectorProps {
  threads: QnxThreadInfo[];
}

function stateBadge(state: string): string {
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
    case "STATE_NANOSLEEP":
      return "border-slate-700 bg-slate-800/70 text-slate-400";
    default:
      return "border-slate-700/80 bg-slate-800/60 text-slate-300";
  }
}

export function ThreadInspector({ threads }: ThreadInspectorProps) {
  const [filterMode, setFilterMode] = useState<"workload" | "all">("workload");

  const filteredThreads = useMemo(() => {
    if (filterMode === "all") return threads;
    return threads.filter((t) => t.proc.includes("qnx_pulse_daemon"));
  }, [threads, filterMode]);

  const showProcCol = filterMode === "all";

  return (
    <div className="flex flex-col rounded-xl border border-[#1e293b] bg-[#0f172a] p-4">
      {/* Header + Filter Toggle */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
            <Cpu className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Live QNX <code className="font-mono text-cyan-300">/proc</code> Thread Inspector
            </h2>
            <p className="text-xs text-slate-400">
              Real-time <code className="font-mono text-slate-300">DCMD_PROC_TIDSTATUS</code> kernel states ({filteredThreads.length} threads)
            </p>
          </div>
        </div>

        {/* Toggle */}
        <div className="inline-flex rounded-lg border border-[#1e293b] bg-[#070b14] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setFilterMode("workload")}
            className={`rounded-md px-2.5 py-1 font-medium transition-all cursor-pointer ${
              filterMode === "workload"
                ? "bg-cyan-500/20 text-cyan-200"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Workload Only
          </button>
          <button
            type="button"
            onClick={() => setFilterMode("all")}
            className={`rounded-md px-2.5 py-1 font-medium transition-all cursor-pointer ${
              filterMode === "all"
                ? "bg-cyan-500/20 text-cyan-200"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            All QNX Processes
          </button>
        </div>
      </div>

      {/* Scrollable Table */}
      <div className="max-h-[280px] flex-1 overflow-y-auto overflow-x-hidden rounded-lg border border-[#1e293b] bg-[#070b14]/80">
        {filteredThreads.length === 0 ? (
          <div className="flex h-44 items-center justify-center text-xs text-slate-500">
            Waiting for live QNX /proc thread telemetry...
          </div>
        ) : (
          <table className="w-full table-auto border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-[#1e293b] bg-[#0b1222] font-mono text-[10px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-2 py-2">PID</th>
                <th className="px-2 py-2">TID</th>
                <th className="px-2 py-2">Thread</th>
                {showProcCol && <th className="px-2 py-2">Process</th>}
                <th className="px-2 py-2 text-right">Prio</th>
                <th className="px-2 py-2 text-right">Real</th>
                <th className="px-2 py-2 text-right">State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1e293b]/70 font-mono tabular-nums">
              {filteredThreads.map((t) => {
                const isBoosted = t.priority > t.real_priority;
                const shortState = t.state.replace(/^STATE_/, "");
                return (
                  <tr
                    key={`${t.pid}-${t.tid}`}
                    className={`transition-colors hover:bg-slate-800/40 ${
                      isBoosted ? "bg-emerald-500/5" : ""
                    }`}
                  >
                    <td className="px-2 py-1.5 text-slate-400">{t.pid}</td>
                    <td className="px-2 py-1.5 text-slate-300">{t.tid}</td>
                    <td
                      className="max-w-[155px] truncate px-2 py-1.5 font-medium text-slate-100"
                      title={t.name}
                    >
                      {t.name}
                    </td>
                    {showProcCol && (
                      <td
                        className="max-w-[110px] truncate px-2 py-1.5 text-slate-400"
                        title={t.proc}
                      >
                        {t.proc}
                      </td>
                    )}
                    <td className="px-2 py-1.5 text-right">
                      <span
                        className={`inline-flex items-center justify-end gap-0.5 font-semibold ${
                          isBoosted
                            ? "text-emerald-300"
                            : t.priority >= 60
                            ? "text-cyan-300"
                            : t.priority >= 30
                            ? "text-amber-300"
                            : "text-slate-300"
                        }`}
                      >
                        {isBoosted && <ArrowUpRight className="h-3 w-3" />}
                        {t.priority}
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-right text-slate-400">
                      {t.real_priority}
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <span
                        title={t.state}
                        className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${stateBadge(
                          t.state
                        )}`}
                      >
                        {shortState}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
